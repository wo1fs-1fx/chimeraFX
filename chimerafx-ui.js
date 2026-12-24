
/* ---- ui/src/00-dom.js ---- */
/*
 * ChimeraFX Studio — DOM helpers, icon set, menus, toasts and modal dialogs.
 *
 * Classic script (no modules). Creates the shared `window.ChimeraFXUI` namespace that
 * every other UI file receives as `UI`. Nothing in here touches the engine at
 * load time.
 *
 *   UI.dom.h(tag, attrs, ...children)   element factory (HTML + common SVG tags)
 *   UI.dom.$ / $$ / on / debounce / rafThrottle / clamp
 *   UI.dom.resizer(el, opts)            a separator handle: drag, arrows, Home / End, double-click for the default
 *   UI.dom.icon(name, size)             inline SVG icon (1.5px non-scaling stroke)
 *   UI.dom.toolIcon(key, size)          icon for a tool def's `icon` key (tool meaning of shared keys)
 *   UI.dom.MARK_ROWS / markSvg(opts)    the ChimeraFX dot mark (rows + SVG markup string)
 *   UI.dom.menu(anchor, items, opts)    popover menu (keyboard navigable)
 *   UI.dom.toast(text, opts)            transient notification
 *   UI.dom.modal / prompt / confirm     small dialogs (no window.prompt: it is unavailable in UXP)
 */
window.ChimeraFXUI = window.ChimeraFXUI || {};
(function (UI, LS) {
  'use strict';

  var D = UI.dom = {};
  var SVGNS = 'http://www.w3.org/2000/svg';
  var SVG_TAGS = {
    svg: 1, path: 1, circle: 1, ellipse: 1, line: 1, polyline: 1, polygon: 1, rect: 1, g: 1,
    defs: 1, linearGradient: 1, radialGradient: 1, stop: 1, clipPath: 1, mask: 1, use: 1, text: 1, tspan: 1
  };
  var hasOwn = Object.prototype.hasOwnProperty;

  // ---------------------------------------------------------------------------
  // Element factory
  // ---------------------------------------------------------------------------
  function isChildLike(v) {
    return v === null || v === undefined || typeof v !== 'object' || Array.isArray(v) || !!v.nodeType;
  }

  function append(el, child) {
    if (child === null || child === undefined || child === false || child === true) return;
    if (Array.isArray(child)) { for (var i = 0; i < child.length; i++) append(el, child[i]); return; }
    if (child.nodeType) { el.appendChild(child); return; }
    el.appendChild(document.createTextNode(String(child)));
  }
  D.append = append;

  var PROPS = { value: 1, checked: 1, disabled: 1, selected: 1, htmlFor: 1, tabIndex: 1, indeterminate: 1, readOnly: 1, multiple: 1 };

  function setAttrs(el, attrs, isSvg) {
    for (var k in attrs) {
      if (!hasOwn.call(attrs, k)) continue;
      var v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class' || k === 'className') {
        var cls = Array.isArray(v) ? v.filter(Boolean).join(' ') : String(v);
        if (isSvg) el.setAttribute('class', cls); else el.className = cls;
      } else if (k === 'style') {
        if (typeof v === 'string') el.style.cssText = v;
        else {
          for (var s in v) {
            if (!hasOwn.call(v, s) || v[s] === undefined || v[s] === null) continue;
            if (s.indexOf('--') === 0) el.style.setProperty(s, String(v[s]));
            else el.style[s] = v[s];
          }
        }
      } else if (k === 'dataset') {
        for (var d in v) if (hasOwn.call(v, d) && v[d] !== undefined && v[d] !== null) el.setAttribute('data-' + d.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); }), String(v[d]));
      } else if (k.length > 2 && k.charAt(0) === 'o' && k.charAt(1) === 'n' && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'html') {
        el.innerHTML = v; // static, trusted markup only
      } else if (k === 'text') {
        el.textContent = String(v);
      } else if (!isSvg && PROPS[k]) {
        el[k] = v;
      } else if (v === true) {
        el.setAttribute(k, '');
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }

  /** h(tag, attrs, ...children) — attrs may be omitted (a child in its place is accepted). */
  function h(tag, attrs) {
    var isSvg = SVG_TAGS[tag] === 1;
    var el = isSvg ? document.createElementNS(SVGNS, tag) : document.createElement(tag);
    var start = 2;
    if (attrs !== undefined) {
      if (isChildLike(attrs)) start = 1;
      else setAttrs(el, attrs, isSvg);
    }
    for (var i = start; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  D.h = h;

  D.$ = function (sel, root) { return (root || document).querySelector(sel); };
  D.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /** Adds a listener and returns a function that removes it. */
  D.on = function (el, ev, fn, opts) {
    var o = opts === undefined ? false : opts;
    el.addEventListener(ev, fn, o);
    return function off() { el.removeEventListener(ev, fn, o); };
  };

  D.empty = function (el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; };
  D.remove = function (el) { if (el && el.parentNode) el.parentNode.removeChild(el); };
  D.clamp = function (x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); };
  D.toggleClass = function (el, cls, on) { if (el) el.classList[on ? 'add' : 'remove'](cls); };

  var uidN = 0;
  D.uid = function (prefix) { uidN += 1; return (prefix || 'g') + uidN.toString(36) + Math.floor(Math.random() * 1e6).toString(36); };

  D.now = function () { return (window.performance && performance.now) ? performance.now() : Date.now(); };

  // ---------------------------------------------------------------------------
  // Timing helpers
  // ---------------------------------------------------------------------------
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window)
    : function (f) { return setTimeout(function () { f(D.now()); }, 16); };
  var caf = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : clearTimeout;
  D.raf = raf;
  D.caf = caf;

  /** requestIdleCallback with a setTimeout fallback (Safari 16 has no rIC). */
  D.idle = function (fn, timeout) {
    if (window.requestIdleCallback) return window.requestIdleCallback(fn, { timeout: timeout || 500 });
    return setTimeout(function () {
      var start = D.now();
      fn({ didTimeout: false, timeRemaining: function () { return Math.max(0, 12 - (D.now() - start)); } });
    }, 24);
  };
  D.cancelIdle = function (id) {
    if (window.cancelIdleCallback) window.cancelIdleCallback(id); else clearTimeout(id);
  };

  D.debounce = function (fn, ms) {
    var t = null, args = null, self = null;
    function run() { t = null; var a = args; args = null; fn.apply(self, a || []); }
    function d() { args = arguments; self = this; if (t) clearTimeout(t); t = setTimeout(run, ms); }
    d.cancel = function () { if (t) { clearTimeout(t); t = null; } };
    d.flush = function () { if (t) { clearTimeout(t); run(); } };
    d.pending = function () { return t !== null; };
    return d;
  };

  /** Calls fn at most once per animation frame with the latest arguments. */
  D.rafThrottle = function (fn) {
    var id = null, args = null, self = null;
    function run() { id = null; var a = args; args = null; fn.apply(self, a || []); }
    function t() { args = arguments; self = this; if (id === null) id = raf(run); }
    t.cancel = function () { if (id !== null) { caf(id); id = null; } };
    t.flush = function () { if (id !== null) { caf(id); run(); } };
    return t;
  };

  /**
   * Makes `el` (role separator) a handle that resizes something along one axis: drag it (a 2 px
   * dead zone, then the size follows the pointer; 'is-dragging' on the handle meanwhile), arrows
   * (±step: along the axis they move the handle, across it Up / Right grows and Down / Left
   * shrinks), Home / End (the range's ends), double-click or Enter (the default: set(null)).
   * Sizes are rounded and kept in range() before set() sees them. opts:
   *   axis: 'x' | 'y'; sign: 1 when the pointer moving right / down makes the size larger, -1 when smaller;
   *   get(): the size now (px); range(): { min, max } (px);
   *   set(px | null, final): applies a size (null: the default). final: the end of a drag, a key, a double-click;
   *   step: px per arrow key (16); onStart() / onEnd(moved): around a drag.
   * Returns { sync() }: updates aria-valuemin / -max / -now (call it when the size changed elsewhere).
   * (The footer's handle in 70-chain predates this; it steps by whole rows.)
   */
  D.resizer = function (el, opts) {
    var axis = opts.axis === 'y' ? 'y' : 'x', sign = opts.sign < 0 ? -1 : 1, step = opts.step > 0 ? opts.step : 16;
    var drag = null;
    function pos(e) { return axis === 'x' ? e.clientX : e.clientY; }
    function sync() {
      var rg = opts.range();
      el.setAttribute('aria-valuemin', String(Math.round(rg.min)));
      el.setAttribute('aria-valuemax', String(Math.round(Math.max(rg.min, rg.max))));
      el.setAttribute('aria-valuenow', String(Math.round(opts.get())));
    }
    function apply(px, final) {
      var rg = opts.range();
      opts.set(px === null ? null : Math.round(D.clamp(px, rg.min, Math.max(rg.min, rg.max))), !!final);
      sync();
    }
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { at: pos(e), size: opts.get(), moved: false, last: null };
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      el.classList.add('is-dragging');
      if (opts.onStart) opts.onStart();
    });
    el.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var d = pos(e) - drag.at;
      if (!drag.moved && Math.abs(d) < 2) return;
      drag.moved = true;
      drag.last = drag.size + sign * d;
      apply(drag.last, false);
    });
    function end() {
      if (!drag) return;
      var d = drag;
      drag = null;
      el.classList.remove('is-dragging');
      if (d.moved) apply(d.last, true);
      if (opts.onEnd) opts.onEnd(d.moved);
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('dblclick', function (e) { e.preventDefault(); apply(null, true); });
    el.addEventListener('keydown', function (e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var k = e.key, now = opts.get(), next;
      var x = axis === 'x';
      if (k === (x ? 'ArrowRight' : 'ArrowDown')) next = now + sign * step;
      else if (k === (x ? 'ArrowLeft' : 'ArrowUp')) next = now - sign * step;
      else if (k === (x ? 'ArrowUp' : 'ArrowRight')) next = now + step;
      else if (k === (x ? 'ArrowDown' : 'ArrowLeft')) next = now - step;
      else if (k === 'Home') next = opts.range().min;
      else if (k === 'End') next = opts.range().max;
      else if (k === 'Enter') { e.preventDefault(); apply(null, true); return; }
      else return;
      e.preventDefault();
      apply(next, true);
    });
    sync();
    return { sync: sync };
  };

  /** True when keyboard input is going into a text-entry control. */
  D.isTyping = function (el) {
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    var tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    var t = (el.type || 'text').toLowerCase();
    return ['checkbox', 'radio', 'button', 'range', 'color', 'submit', 'reset', 'file', 'image'].indexOf(t) < 0;
  };

  /** Human readable label from a camelCase key ("shadowHue" -> "Shadow Hue"). */
  D.humanize = function (key) {
    return String(key || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, function (c) { return c.toUpperCase(); });
  };

  // At most this many bytes of UTF-8 in a file name before its extension: with any extension
  // the Studio adds ('_65.cube', '.cfxlook', '.tiff') it stays under the 255-byte limit of
  // macOS and Windows file names.
  var SLUG_BYTES = 200;
  /**
   * File-name friendly slug of `s`: without the characters file systems refuse (\ / : * ? " < > |)
   * and half surrogate pairs; each run of white space and control characters (U+0000-U+001F,
   * U+007F) becomes one space; at most SLUG_BYTES bytes of UTF-8, cut between characters (never
   * inside a surrogate pair); no dots or spaces at the end (Windows drops them). `fallback`
   * (default 'untitled') when nothing is left.
   */
  D.slug = function (s, fallback) {
    // Half a surrogate pair is not text: it goes first, so the white space around it is joined and trimmed too.
    var str = String(s || '').replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, function (m) { return m.length === 2 ? m : ''; })
      .replace(/[\\/:*?"<>|]+/g, '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
    var out = '', bytes = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i), ch = str.charAt(i), n = c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
      if (c >= 0xd800 && c <= 0xdbff) { ch = str.slice(i, i + 2); n = 4; i++; } // a whole pair: 4 bytes
      if (bytes + n > SLUG_BYTES) break;
      out += ch; bytes += n;
    }
    return out.replace(/[. ]+$/, '') || fallback || 'untitled';
  };

  // ---------------------------------------------------------------------------
  // Icons — 24x24 grid, drawn with a 1.5px non-scaling stroke (see styles.css).
  // Tool icon keys follow docs/ENGINE.md; UI keys follow docs/UI.md.
  // ---------------------------------------------------------------------------
  var DOTS = ' style="stroke-width:2.6"';
  var ICONS = {
    // --- UI ---------------------------------------------------------------
    // undo and redo are Lucide's undo-2 and redo-2 (ISC License: THIRD_PARTY_NOTICES.md).
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3.5 3.5l17 17"/><path d="M10.4 5.6c.5-.1 1-.1 1.6-.1 6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.9 3.8"/><path d="M6.6 6.7C4 8.5 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.9 0 3.5-.6 4.9-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    folder: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.3l2 2.2H19A1.5 1.5 0 0 1 20.5 9.2v8.3A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.6"/><path d="M3.5 16.5l4.5-4 3.5 3 3-2.5 6 5"/>',
    save: '<path d="M5 4h10.8L20 8.2V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M8 4v4.5h7V4"/><path d="M7.5 20v-6h9v6"/>',
    download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
    upload: '<path d="M12 15.5V4.5M7.5 9L12 4.5 16.5 9"/><path d="M5 19.5h14"/>',
    settings: '<path d="M4 7h8.5M16.5 7H20M4 17h3.5M11.5 17H20"/><circle cx="14.5" cy="7" r="2"/><circle cx="9.5" cy="17" r="2"/>',
    scopes: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M6.5 15l3-5 3 3.5 3-6.5 2.5 4.5"/>',
    split: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M12 3v18"/><path d="M3.5 10.5L9 5M3.5 16L12 7.5M7 19l5-5" opacity=".45"/>',
    before: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M3.5 16l5-4 3.5 3 2.5-2 6 4.5"/>',
    after: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M3.5 16l5-4 3.5 3 2.5-2 6 4.5"/><path d="M16 7.5v3.5M14.25 9.25h3.5"/>',
    fit: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
    zoom: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M11 8.25v5.5M8.25 11h5.5"/>',
    zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5M8.25 11h5.5"/>',
    chevronDown: '<path d="M6.5 9.5l5.5 5.5 5.5-5.5"/>',
    chevronUp: '<path d="M6.5 14.5L12 9l5.5 5.5"/>',
    chevronRight: '<path d="M9.5 6.5l5.5 5.5-5.5 5.5"/>',
    chevronLeft: '<path d="M14.5 6.5L9 12l5.5 5.5"/>',
    arrowRight: '<path d="M5 12h13M13.5 7.5L18 12l-4.5 4.5"/>',
    drag: '<path d="M9 6.5h.01M15 6.5h.01M9 12h.01M15 12h.01M9 17.5h.01M15 17.5h.01"' + DOTS + '/>',
    reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/><path d="M10.25 11v5M13.75 11v5"/>',
    duplicate: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="1.5"/><path d="M15.5 8.5V5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3"/>',
    menu: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
    more: '<path d="M6 12h.01M12 12h.01M18 12h.01"' + DOTS + '/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    warn: '<path d="M12 4.5l8.5 15h-17z"/><path d="M12 10v4.5M12 17.2h.01"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8h.01"/>',
    panelLeft: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M9.5 4.5v15"/>',
    panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M14.5 4.5v15"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
    sliders: '<path d="M6 4v5M6 13v7M12 4v9M12 17v3M18 4v3M18 11v9"/><path d="M4 11h4M10 15h4M16 9h4"/>',
    tools: '<path d="M5 6.5h14M5 12h14M5 17.5h9"/><circle cx="18" cy="17.5" r="1.5"/>',
    export: '<path d="M14 4.5h5.5V10M19.5 4.5L11 13"/><path d="M17 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7h5"/>',
    import: '<path d="M10 14V8.5M10 14h5.5M10 14l8.5-8.5"/><path d="M17 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7h5"/>',
    edit: '<path d="M14.5 5.5l4 4L9 19H5v-4z"/><path d="M12.5 7.5l4 4"/>',
    apply: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    spinner: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5"/>',
    dot: '<circle cx="12" cy="12" r="3"/>',
    aperture: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5l3.2 7.3M20.1 9.4l-7.9 1M17.3 18.6l-4.8-6.4M8.2 19.6l3-7.4M3.6 10.6l6.3 4.8M6.8 5.4l4.7 6.4"/>',
    // --- Stages ------------------------------------------------------------
    subject: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c.9-3.8 3.6-5.8 7-5.8s6.1 2 7 5.8"/>',
    matte: '<rect x="7" y="8" width="10" height="8" rx="1"/><path d="M7 8L4 5.5M17 8l3-2.5M7 16l-3 2.5M17 16l3 2.5"/>',
    lens: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v5M20.5 12h-5M12 20.5v-5M3.5 12h5"/>',
    camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.3l1.5-2h5.4l1.5 2h2.3A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="12.8" r="3.4"/>',
    post: '<rect x="3.5" y="4.5" width="17" height="12" rx="1.5"/><path d="M8.5 20h7M12 16.5V20"/><path d="M6.5 13c2.2 0 3-5 5.5-5s3.3 5 5.5 5"/>',
    top: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12.5l8.5 4.5 8.5-4.5" opacity=".55"/><path d="M3.5 16.5l8.5 4.5 8.5-4.5" opacity=".3"/>',
    layers: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12l8.5 4.5 8.5-4.5"/><path d="M3.5 16l8.5 4.5 8.5-4.5"/>',
    // --- Tools ---------------------------------------------------------------
    sun: '<circle cx="12" cy="12" r="3.8"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M5.6 18.4l1.6-1.6M16.8 7.2l1.6-1.6"/>',
    contrast: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
    levels: '<path d="M4 17h16"/><path d="M6.5 17v-3M9.5 17V9.5M12.5 17V6.5M15.5 17v-6M18 17v-2.5"/><path d="M4.5 20.5l1.5-2 1.5 2zM16.5 20.5l1.5-2 1.5 2z"/>',
    curve: '<rect x="3.5" y="3.5" width="17" height="17" rx="1.5"/><path d="M3.5 20.5C9.5 20.5 9 12 12 12s2.5-8.5 8.5-8.5"/>',
    rolloff: '<path d="M4 20l8.5-8.5c2.2-2.2 4.5-3.4 7.5-3.8"/><path d="M4 4v16h16" opacity=".45"/>',
    fade: '<path d="M4 7h16"/><path d="M4 12h16" opacity=".6"/><path d="M4 17h16" opacity=".3"/>',
    spot: '<circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="7.8" stroke-dasharray="2.2 2.6"/>',
    saturation: '<path d="M12 3.5s-6 6.6-6 10.6a6 6 0 0 0 12 0c0-4-6-10.6-6-10.6z"/><path d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2.5" opacity=".6"/>',
    temperature: '<path d="M10 14.3V5.5a2 2 0 0 1 4 0v8.8a4 4 0 1 1-4 0z"/><path d="M12 9.5v7"/>',
    wheels: '<circle cx="8" cy="9" r="4.5"/><circle cx="16" cy="9" r="4.5"/><circle cx="12" cy="16" r="4.5"/>',
    hue: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/><path d="M12 3.5V9M12 15v5.5M4.6 7.8l4.8 2.7M14.6 13.5l4.8 2.7M4.6 16.2l4.8-2.7M14.6 10.5l4.8-2.7"/>',
    splitTone: '<circle cx="12" cy="12" r="8.5"/><path d="M6 18L18 6"/><path d="M6 18a8.5 8.5 0 0 1 12-12z" fill="currentColor" fill-opacity=".35" stroke="none"/>',
    tint: '<path d="M5 13l7-7 6 6-7 7z"/><path d="M5 13h13"/><path d="M19.5 15.5s1.8 2 1.8 3.2a1.8 1.8 0 0 1-3.6 0c0-1.2 1.8-3.2 1.8-3.2z"/>',
    filter: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="6"/><path d="M8.6 10.2l2.4-2.4" opacity=".6"/>',
    duotone: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5" fill="currentColor" fill-opacity=".35"/>',
    bw: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 20L20 4v14.5a1.5 1.5 0 0 1-1.5 1.5z" fill="currentColor" stroke="none"/>',
    film: '<rect x="5" y="3.5" width="14" height="17" rx="1"/><path d="M8.5 3.5v17M15.5 3.5v17M5 8h3.5M5 12h3.5M5 16h3.5M15.5 8H19M15.5 12H19M15.5 16H19"/>',
    print: '<rect x="4.5" y="4" width="15" height="16" rx="1"/><rect x="7" y="6.5" width="10" height="8"/><path d="M7 17.5h5"/>',
    bleach: '<path d="M9.5 3.5h5M10.5 3.5v5.7L5.3 18.4a1.4 1.4 0 0 0 1.2 2.1h11a1.4 1.4 0 0 0 1.2-2.1L13.5 9.2V3.5"/><path d="M7.5 14.5h9"/>',
    lut: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>',
    grain: '<path d="M6 6h.01M12 5h.01M18 7h.01M8.5 11h.01M15 10.5h.01M5 15.5h.01M11.5 15h.01M18.5 14h.01M8 19h.01M14.5 19.5h.01"' + DOTS + '/>',
    diffusion: '<circle cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r="6.5" opacity=".55"/><circle cx="12" cy="12" r="9.2" opacity=".25"/>',
    glow: '<circle cx="12" cy="12" r="3"/><path d="M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2"/><circle cx="12" cy="12" r="7.5" opacity=".4"/>',
    fog: '<path d="M4 9c2.5-1.5 5-1.5 8 0s5.5 1.5 8 0M4 13c2.5-1.5 5-1.5 8 0s5.5 1.5 8 0M4 17c2.5-1.5 5-1.5 8 0s5.5 1.5 8 0"/>',
    gradient: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 11h16"/><path d="M5.5 4h13A1.5 1.5 0 0 1 20 5.5V11H4V5.5A1.5 1.5 0 0 1 5.5 4z" fill="currentColor" fill-opacity=".3" stroke="none"/>',
    star: '<path d="M12 2.5v19M2.5 12h19"/><path d="M8 8l8 8M16 8l-8 8" opacity=".5"/><circle cx="12" cy="12" r="1.6"/>',
    streak: '<path d="M2.5 12h19"/><path d="M6.5 9.5h11M6.5 14.5h11" opacity=".5"/><circle cx="12" cy="12" r="1.8"/>',
    vignette: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><ellipse cx="12" cy="12" rx="6" ry="4.2"/>',
    edge: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><rect x="6.5" y="8" width="11" height="8" rx="3" stroke-dasharray="2 2"/>',
    tilt: '<path d="M3 10l18-3M3 17l18-3"/><path d="M3 4.5h18M3 20.5h18" opacity=".35"/>',
    distortion: '<path d="M4.5 5c4.8 2 10.2 2 15 0M4.5 19c4.8-2 10.2-2 15 0M5 4.5c-2 4.8-2 10.2 0 15M19 4.5c2 4.8 2 10.2 0 15"/><path d="M12 5.5v13M5.5 12h13" opacity=".5"/>',
    aberration: '<circle cx="10.5" cy="12" r="6"/><circle cx="13.5" cy="12" r="6" stroke-dasharray="2.4 2"/>',
    clarity: '<path d="M12 3.5l7 6.5-7 10.5-7-10.5z"/><path d="M5 10h14M9.5 4.5L12 10l2.5-5.5"/>',
    skin: '<circle cx="12" cy="11.5" r="7.5"/><path d="M9.3 10h.01M14.7 10h.01"' + DOTS + '/><path d="M9.3 14.2a3.6 3.6 0 0 0 5.4 0"/>',
    sharpen: '<path d="M4 20L20 4"/><path d="M9 20L20 9M14 20l6-6" opacity=".5"/>',
    letterbox: '<rect x="3" y="4.5" width="18" height="15" rx="1.5"/><path d="M4.5 4.5h15A1.5 1.5 0 0 1 21 6v2.5H3V6a1.5 1.5 0 0 1 1.5-1.5zM3 15.5h18V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" fill="currentColor" fill-opacity=".45" stroke="none"/>'
  };
  // Aliases so either spelling works.
  ICONS.x = ICONS.close;
  ICONS.add = ICONS.plus;
  ICONS.warning = ICONS.warn;
  ICONS.bwTone = ICONS.bw;
  ICONS.exposure = ICONS.sun;

  // Tool icon keys (docs/ENGINE.md) that collide with UI icon keys (docs/UI.md): the tool
  // meaning wins wherever a tool is drawn (chips, library, controls, menus).
  var TOOL_ICON_ALIASES = { split: 'splitTone' };

  var iconCache = Object.create(null);
  var holder = null;

  /** Returns a fresh <svg> element for the icon (unknown names render a dot). */
  D.icon = function (name, size) {
    var key = (ICONS[name] ? name : 'dot') + '@' + (size || 16);
    var proto = iconCache[key];
    if (!proto) {
      var s = size || 16;
      holder = holder || document.createElement('div');
      holder.innerHTML = '<svg xmlns="' + SVGNS + '" viewBox="0 0 24 24" width="' + s + '" height="' + s +
        '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"' +
        ' aria-hidden="true" focusable="false" class="ic ic-' + (ICONS[name] ? name : 'dot') + '">' +
        (ICONS[name] || ICONS.dot) + '</svg>';
      proto = holder.firstChild;
      holder.removeChild(proto);
      iconCache[key] = proto;
    }
    return proto.cloneNode(true);
  };
  D.hasIcon = function (name) { return !!ICONS[name]; };
  D.iconNames = function () { return Object.keys(ICONS); };
  /** Icon key for a tool definition's `icon` (tool namespace: 'split' = split toning, not the split view). */
  D.toolIconKey = function (name) {
    return name && hasOwn.call(TOOL_ICON_ALIASES, name) ? TOOL_ICON_ALIASES[name] : (name || 'dot');
  };
  D.toolIcon = function (name, size) { return D.icon(D.toolIconKey(name), size); };

  /** Replaces <i data-icon="name" data-size="16"></i> placeholders inside root with SVGs. */
  D.hydrateIcons = function (root) {
    D.$$('[data-icon]', root).forEach(function (ph) {
      if (ph.getAttribute('data-icon-done')) return;
      var svg = D.icon(ph.getAttribute('data-icon'), +(ph.getAttribute('data-size') || 16));
      ph.setAttribute('data-icon-done', '1');
      ph.appendChild(svg);
    });
  };

  // ---------------------------------------------------------------------------
  // The ChimeraFX mark — the Chimera family's 18 x 14 dot grid (three triangles)
  // with the ChimeraFX node lit between their tips: 2 x 2 dots of orange, like
  // ChimeraLink's ice node. Data only; nothing touches the DOM here.
  // scripts/icons.mjs draws the plugin and panel icons from the same rows
  // (tests/ui-static.test.mjs checks that the two copies match).
  //   '#' triangle dot · 'o' node dot · '.' empty
  // markSvg() paints with the gradient #cfx-lit and the filter #cfx-glow, defined
  // once in the <svg class="sprite"> at the top of ui/index.html.
  // ---------------------------------------------------------------------------
  D.MARK_ROWS = Object.freeze([
    '......######......',
    '.....########.....',
    '.....########.....',
    '......######......',
    '......######......',
    '.......####.......',
    '.##.....##.....##.',
    '#####........#####',
    '######..oo..######',
    '#######.oo.#######',
    '#######....#######',
    '######......######',
    '#####........#####',
    '.##............##.'
  ]);
  var MARK_INK = { lit: { '#': 'url(#cfx-lit)', o: '#fc8c45' }, dim: { '#': '#4a5057', o: '#30353b' } };

  /**
   * markSvg({ className, width, height, dim }) -> SVG markup string of the mark
   * (viewBox 0 0 18 14; default 36 x 28 = 2 px a block). dim: the unlit look
   * (dark dots, no glow) for empty states.
   */
  D.markSvg = function (o) {
    o = o || {};
    var ink = o.dim ? MARK_INK.dim : MARK_INK.lit;
    var dots = { '#': [], o: [] };
    D.MARK_ROWS.forEach(function (row, y) {
      for (var x = 0; x < row.length; x++) {
        var k = row.charAt(x);
        if (!dots[k]) continue;
        // The filter goes on each node dot: WebKit paints only the first circle of a filtered group.
        dots[k].push('<circle cx="' + (x + 0.5) + '" cy="' + (y + 0.5) + '" r=".39"' + (k !== '#' && !o.dim ? ' filter="url(#cfx-glow)"' : '') + '/>');
      }
    });
    return '<svg xmlns="' + SVGNS + '" class="' + (o.className || 'cfx-mark') + '" viewBox="0 0 18 14" width="' + (o.width || 36) +
      '" height="' + (o.height || 28) + '" aria-hidden="true" focusable="false">' +
      ['#', 'o'].map(function (k) { return '<g fill="' + ink[k] + '">' + dots[k].join('') + '</g>'; }).join('') + '</svg>';
  };

  // ---------------------------------------------------------------------------
  // Overlay root (menus, toasts, modals)
  // ---------------------------------------------------------------------------
  function overlayRoot() {
    var r = document.getElementById('overlay-root');
    if (!r) { r = h('div', { id: 'overlay-root' }); document.body.appendChild(r); }
    return r;
  }
  D.overlayRoot = overlayRoot;

  /** Positions a fixed popover next to an anchor rect, keeping it on screen. */
  D.placePopover = function (pop, anchorRect, opts) {
    opts = opts || {};
    var vw = window.innerWidth, vh = window.innerHeight, m = 6;
    pop.style.left = '0px'; pop.style.top = '0px';
    var pr = pop.getBoundingClientRect();
    var x = opts.align === 'right' ? anchorRect.right - pr.width : anchorRect.left;
    var y = anchorRect.bottom + 4;
    if (y + pr.height > vh - m) {
      var above = anchorRect.top - 4 - pr.height;
      y = above >= m ? above : Math.max(m, vh - m - pr.height);
    }
    x = D.clamp(x, m, Math.max(m, vw - m - pr.width));
    pop.style.left = Math.round(x) + 'px';
    pop.style.top = Math.round(y) + 'px';
  };

  // ---------------------------------------------------------------------------
  // Menus
  // ---------------------------------------------------------------------------
  var openMenu = null;

  /**
   * menu(anchor | {x, y}, items, opts) -> { close() }
   * items: { label, icon, hint, disabled, danger, checked, radio, onSelect } | { separator: true } | { header: 'Text' }
   * `checked` makes an item a menuitemcheckbox (on/off); with `radio: true` it is a menuitemradio
   * instead (one choice of several, e.g. a folder). Both carry aria-checked.
   */
  D.menu = function (anchor, items, opts) {
    opts = opts || {};
    // A pointerdown on the anchor of an open menu closes it; swallow the click that follows
    // so the anchor behaves as a toggle.
    if (anchor && anchor.nodeType && anchor._cfxMenuClosedAt && Date.now() - anchor._cfxMenuClosedAt < 450) {
      anchor._cfxMenuClosedAt = 0;
      return null;
    }
    if (openMenu) openMenu.close(true);
    var prevFocus = document.activeElement;
    var el = h('div', { class: ['menu', opts.className], role: 'menu', tabindex: '-1' });
    var buttons = [];
    items.forEach(function (it) {
      if (!it) return;
      if (it.separator) { el.appendChild(h('div', { class: 'menu-sep', role: 'separator' })); return; }
      if (it.header) { el.appendChild(h('div', { class: 'menu-header' }, it.header)); return; }
      var checkable = it.radio || it.checked !== undefined;
      var b = h('button', {
        class: ['menu-item', it.danger && 'is-danger', it.checked && 'is-checked'],
        type: 'button', role: it.radio ? 'menuitemradio' : (checkable ? 'menuitemcheckbox' : 'menuitem'),
        disabled: !!it.disabled, tabindex: '-1', title: it.title || null
      },
      h('span', { class: 'menu-icon' }, it.icon ? D.icon(it.icon, 15) : (it.checked ? D.icon('check', 15) : null)),
      h('span', { class: 'menu-label' }, it.label),
      it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null);
      if (checkable) b.setAttribute('aria-checked', it.checked ? 'true' : 'false');
      b.addEventListener('click', function (e) {
        e.preventDefault();
        if (it.disabled) return;
        api.close();
        // Called synchronously inside the click so file pickers keep user activation.
        if (it.onSelect) it.onSelect(e);
      });
      b.addEventListener('mouseenter', function () { if (!it.disabled) b.focus(); });
      buttons.push(b);
      el.appendChild(b);
    });
    overlayRoot().appendChild(el);

    var rect;
    if (anchor && anchor.getBoundingClientRect) {
      rect = anchor.getBoundingClientRect();
      anchor.setAttribute('aria-expanded', 'true');
      anchor.classList.add('is-open');
    } else {
      rect = { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
    }
    D.placePopover(el, rect, { align: opts.align });
    el.classList.add('is-in');

    function enabled() { return buttons.filter(function (b) { return !b.disabled; }); }
    function move(dir) {
      var list = enabled(); if (!list.length) return;
      var i = list.indexOf(document.activeElement);
      i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
      list[i].focus();
    }
    function onKey(e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Home') { e.preventDefault(); var l = enabled(); if (l.length) l[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); var l2 = enabled(); if (l2.length) l2[l2.length - 1].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); api.close(); }
      else if (e.key === 'Tab') { api.close(true); }
    }
    function onDown(e) {
      if (el.contains(e.target)) return;
      if (anchor && anchor.contains && anchor.contains(e.target)) { anchor._cfxMenuClosedAt = Date.now(); api.close(true); return; }
      api.close(true);
    }
    function onScroll(e) { if (!el.contains(e.target)) api.close(true); }
    var offs = [
      D.on(el, 'keydown', onKey),
      D.on(document, 'pointerdown', onDown, true),
      D.on(window, 'blur', function () { api.close(true); }),
      D.on(window, 'resize', function () { api.close(true); }),
      D.on(document, 'scroll', onScroll, true)
    ];
    var closed = false;
    var api = {
      el: el,
      close: function (silent) {
        if (closed) return;
        closed = true;
        offs.forEach(function (f) { f(); });
        D.remove(el);
        if (anchor && anchor.setAttribute) { anchor.setAttribute('aria-expanded', 'false'); anchor.classList.remove('is-open'); }
        if (openMenu === api) openMenu = null;
        if (!silent && prevFocus && prevFocus.focus && document.body.contains(prevFocus)) { try { prevFocus.focus(); } catch (e) { /* ignore */ } }
        if (opts.onClose) opts.onClose();
      }
    };
    openMenu = api;
    var first = enabled()[0];
    if (first && opts.focusFirst !== false) first.focus(); else el.focus();
    return api;
  };
  D.closeMenus = function () { if (openMenu) openMenu.close(true); };

  // ---------------------------------------------------------------------------
  // Toasts
  // ---------------------------------------------------------------------------
  var toastBox = null;
  var toastRecent = Object.create(null);

  /** toast(text, { kind: 'info'|'ok'|'warn'|'error', timeout, sticky, once }) -> { close, update } */
  D.toast = function (text, opts) {
    opts = opts || {};
    var kind = opts.kind || 'info';
    var t = Date.now();
    if (opts.once !== false) {
      var k = kind + ':' + text;
      if (toastRecent[k] && t - toastRecent[k] < 1500) return { close: function () {}, update: function () {} };
      // Forget old entries so the de-duplication map can't grow without bound.
      for (var old in toastRecent) if (t - toastRecent[old] >= 1500) delete toastRecent[old];
      toastRecent[k] = t;
    }
    if (!toastBox || !toastBox.parentNode) { toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); overlayRoot().appendChild(toastBox); }
    var icon = kind === 'error' || kind === 'warn' ? 'warn' : (kind === 'ok' ? 'check' : 'info');
    var textEl = h('div', { class: 'toast-text' }, text);
    var closeBtn = h('button', { class: 'toast-close', type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss' }, D.icon('close', 13));
    var el = h('div', { class: 'toast toast-' + kind }, h('span', { class: 'toast-icon' }, D.icon(icon, 15)), textEl, closeBtn);
    toastBox.appendChild(el);
    D.raf(function () { el.classList.add('is-in'); });
    var timer = null;
    var api = {
      close: function () {
        if (timer) clearTimeout(timer);
        el.classList.remove('is-in');
        el.classList.add('is-out');
        setTimeout(function () { D.remove(el); }, 220);
      },
      update: function (s) { textEl.textContent = s; }
    };
    closeBtn.addEventListener('click', api.close);
    if (!opts.sticky) timer = setTimeout(api.close, opts.timeout || (kind === 'error' ? 7000 : (kind === 'warn' ? 5500 : 3200)));
    return api;
  };

  // ---------------------------------------------------------------------------
  // Modal dialogs
  // ---------------------------------------------------------------------------
  var modalDepth = 0;
  var MODAL_SETTLE_MS = 500; // the longest double-click interval most systems allow
  // What a press inside a dialog may focus (D.modal): anything else keeps the focus where it is.
  var MODAL_FOCUSABLE = 'input, textarea, select, button, a[href], [tabindex], [contenteditable]';
  D.modalOpen = function () { return modalDepth > 0; };

  /**
   * modal({ title, body, buttons: [{ label, value, primary, danger }], dismissable, className, onOpen })
   *   -> { el, close(value), promise }
   */
  D.modal = function (opts) {
    opts = opts || {};
    D.closeMenus();
    // Widget popovers (color picker) sit above everything; don't leave one over the dialog.
    if (UI.widgets && typeof UI.widgets.closePopovers === 'function') { try { UI.widgets.closePopovers(); } catch (e) { /* ignore */ } }
    var prevFocus = document.activeElement;
    var resolveFn;
    var promise = new Promise(function (r) { resolveFn = r; });
    var foot = h('div', { class: 'modal-foot' });
    var titleId = D.uid('mt');
    var box = h('div', { class: ['modal', opts.className], role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'modal-head' }, h('div', { class: 'modal-title', id: titleId }, opts.title || '')),
      h('div', { class: 'modal-body' }, opts.body || null),
      foot);
    var back = h('div', { class: 'modal-back' }, box);
    var done = false;
    function close(value) {
      if (done) return;
      done = true;
      modalDepth = Math.max(0, modalDepth - 1);
      offKey();
      back.classList.remove('is-in');
      setTimeout(function () { D.remove(back); }, 160);
      if (prevFocus && prevFocus.focus && document.body.contains(prevFocus)) { try { prevFocus.focus(); } catch (e) { /* ignore */ } }
      resolveFn(value);
    }
    (opts.buttons || [{ label: 'OK', value: true, primary: true }]).forEach(function (b) {
      var btn = h('button', { type: 'button', class: ['btn', b.primary && 'btn-primary', b.danger && 'btn-danger'] }, b.label);
      btn.addEventListener('click', function () {
        var v = typeof b.value === 'function' ? b.value() : b.value;
        if (v === undefined && b.value !== undefined) return; // validator rejected
        close(v);
      });
      if (b.primary) btn.setAttribute('data-primary', '1');
      foot.appendChild(btn);
    });
    if (opts.dismissable !== false) {
      // A press on the scrim cancels, except the second click of the double-click that opened
      // the dialog (it lands on the new scrim): ignored for a double-click's length.
      var openedAt = Date.now();
      back.addEventListener('pointerdown', function (e) { if (e.target === back && Date.now() - openedAt >= MODAL_SETTLE_MS) close(null); });
    }
    // A press on the scrim, or on the dialog's plain content (its title, its text, a label), never
    // moves the focus to the page (a mousedown's default action): after it Enter, Esc, Tab and
    // typing still reach the dialog (its keys are heard on the scrim), and a cancel's focus stays
    // where close() put it back. A press on a field or a button keeps its default: the focus, the
    // caret, selecting text.
    back.addEventListener('mousedown', function (e) {
      var t = e.target, f = t && t.closest ? t.closest(MODAL_FOCUSABLE) : null;
      if (!f || !back.contains(f)) e.preventDefault();
    });
    var offKey = D.on(back, 'keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (opts.dismissable !== false) close(null); }
      else if (e.key === 'Tab') {
        var f = D.$$('button, input, select, textarea, [tabindex]:not([tabindex="-1"])', box).filter(function (x) { return !x.disabled && x.offsetParent !== null; });
        if (!f.length) return;
        var i = f.indexOf(document.activeElement);
        if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      }
      e.stopPropagation();
    });
    modalDepth += 1;
    overlayRoot().appendChild(back);
    D.raf(function () { back.classList.add('is-in'); });
    var focusEl = D.$('input, textarea, select', box) || D.$('[data-primary]', box) || D.$('button', box);
    if (focusEl) setTimeout(function () { focusEl.focus(); if (focusEl.select && focusEl.tagName === 'INPUT') focusEl.select(); }, 20);
    if (opts.onOpen) opts.onOpen(box, close);
    return { el: box, close: close, promise: promise };
  };

  /** prompt({ title, label, value, okLabel, placeholder }) -> Promise<string|null> */
  D.prompt = function (opts) {
    opts = opts || {};
    var input = h('input', { class: 'field', type: 'text', value: opts.value || '', placeholder: opts.placeholder || '', spellcheck: 'false', maxlength: '120' });
    var body = h('label', { class: 'modal-field' }, opts.label ? h('span', { class: 'modal-label' }, opts.label) : null, input);
    var m = D.modal({
      title: opts.title || 'Name',
      body: [opts.text ? h('p', { class: 'modal-text' }, opts.text) : null, body],
      buttons: [
        { label: 'Cancel', value: null },
        { label: opts.okLabel || 'OK', primary: true, value: function () { var v = input.value.trim(); if (!v && !opts.allowEmpty) { input.focus(); return undefined; } return v; } }
      ]
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); var v = input.value.trim(); if (v || opts.allowEmpty) m.close(v); }
    });
    return m.promise;
  };

  /** confirm({ title, text, okLabel, danger }) -> Promise<boolean> */
  D.confirm = function (opts) {
    opts = opts || {};
    return D.modal({
      title: opts.title || 'Are you sure?',
      body: opts.text ? h('p', { class: 'modal-text' }, opts.text) : null,
      buttons: [
        { label: opts.cancelLabel || 'Cancel', value: false },
        { label: opts.okLabel || 'OK', value: true, primary: !opts.danger, danger: !!opts.danger }
      ]
    }).promise.then(function (v) { return v === true; });
  };

  /** Simple segmented button group: items [{ value, label, icon, title }]. Returns { el, set(value) }. */
  D.segmented = function (items, value, onChange, opts) {
    opts = opts || {};
    var el = h('div', { class: ['seg', opts.className], role: 'radiogroup', 'aria-label': opts.label || null });
    var btns = items.map(function (it) {
      var b = h('button', { type: 'button', class: 'seg-btn', role: 'radio', title: it.title || null, 'data-value': it.value },
        it.icon ? D.icon(it.icon, 14) : null, it.label ? h('span', { class: 'seg-label' }, it.label) : null);
      b.addEventListener('click', function () { set(it.value); onChange(it.value); });
      el.appendChild(b);
      return b;
    });
    function set(v) {
      btns.forEach(function (b, i) {
        var on = items[i].value === v;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
    }
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      var j = (i + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length;
      btns[j].focus(); btns[j].click();
    });
    set(value);
    return { el: el, set: set };
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/10-host.js ---- */
/*
 * ChimeraFX Studio — host bridge (UI.host).
 *
 * Three implementations behind one API (docs/UI.md "UI.host", docs/PHOTOSHOP.md, docs/PHOTOPEA.md):
 *
 *   browser    localStorage, <input type=file>, Blob downloads. "Apply" is not available.
 *   photopea   the Studio is a Photopea plugin (an iframe in photopea.com). It posts script
 *              strings to window.parent; Photopea broadcasts every reply ('done', app.echoToOE
 *              strings, saveToOE files) to all plugin iframes, so each request is tagged with a
 *              nonce and only one runs at a time. init reads the document as a PNG
 *              (saveToOE); apply renders at full resolution here, encodes a PNG and inserts it
 *              as a new layer (app.open(dataURL, null, true)), then names it, sets its opacity
 *              to the strength and clips it to the source layer. Storage and files work as in
 *              the browser (the iframe's own localStorage, same keys).
 *   photoshop  messages with the ChimeraFX UXP plugin (the bridge is JSON-only):
 *                UI -> plugin  window.uxpHost.postMessage(obj)  (the bridge stringifies;
 *                              every message carries a unique `mid` for de-duplication)
 *                plugin -> UI  window 'message' events; e.data is an object or a JSON string
 *              cfx:hello -> cfx:init + N x cfx:image-chunk (slices of ONE base64 string:
 *              concatenate in index order, then decode -> RGBA8), cfx:request/cfx:response RPC
 *              (ids + timeouts; an answer over ~1 MB of JSON comes as cfx:response-chunk slices
 *              of that JSON), cfx:status, cfx:apply, cfx:cancel.
 *
 * Photoshop mode is selected when window.uxpHost exists or the page URL has
 * ?host=photoshop. Without a uxpHost, messages go to window.parent when the page
 * is framed, otherwise a built-in mock plugin answers (handy for testing the
 * whole protocol in a normal browser tab: ui/index.html?host=photoshop).
 * Photopea mode is selected by ?host=photopea, or when the page is framed by photopea.com
 * (location.ancestorOrigins; document.referrer once the page has booted).
 *   blender    the ChimeraFX add-on in Blender serves the Studio from a small HTTP server on
 *              127.0.0.1 and opens it in a browser window (?host=blender&session=<token>). Every
 *              request carries the token in a header. init reads the ChimeraFX node: its look,
 *              the render size and the frame Blender rendered for it (raw RGBA8, display-
 *              referred); storage is a folder Blender keeps; apply sends the look back and
 *              Blender renders it on the node; reload asks Blender to render the preview again.
 *              Files open and save as in the browser (docs/BLENDER.md).
 *   craft      a Craft app of ArtCraft's suite (PhotoCraft…): the ChimeraFX bridge
 *              (craft/chimerafx-craft.mjs) serves the Studio exactly as the Blender add-on does
 *              (?host=craft&app=<id>&session=<token>, the same /api/ routes and session header).
 *              init reads the app's active layer; apply renders the look there at full size and
 *              adds it as a layer; reload reads the layer again (docs/CRAFT.md).
 *
 * API: kind · detect() · init() · apply(look, options) · cancel() · openFile({ accept, binary }) ·
 *      saveFile({ name, text | bytes | blob, mime }) · storage.get/read/set · onStatus(fn) · KEYS ·
 *      passLayers() / setPassLayers(on) / passLayersBlocked() (Photoshop: "Passes as separate
 *      layers") · reload() (Photopea: read the image again; Blender: render it again) ·
 *      photopea { allLayers, setAllLayers, state() } · blender { timing, state() } · craft { timing, state(), app() } ·
 *      appName() (the app the Studio applies to, for messages) · png { encode, decode }
 */
(function (UI, LS) {
  'use strict';

  var PROTOCOL_VERSION = 1;
  var H = UI.host = {};

  // FROZEN — persisted since 0.1.0, do not rename. The user's saved looks (My Looks), the
  // Studio's settings and the browser session live under these keys: in localStorage in a
  // browser, in the plugin's store in Photoshop. A renamed key reads back as "nothing
  // saved", and the next save would overwrite what the user has.
  H.KEYS = Object.freeze({
    userLooks: 'gfxr.userLooks',
    settings: 'gfxr.settings',
    session: 'gfxr.session'
  });
  // FROZEN — persisted since 0.1.0: localStorage prefix of the built-in mock plugin's store.
  var MOCK_PREFIX = 'gfxr.mock.';

  function query(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search || '');
    return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null;
  }

  function hasUxpHost() { return !!(window.uxpHost && typeof window.uxpHost.postMessage === 'function'); }

  // Photopea serves its editor from these origins (the plugin iframe's parent).
  var PHOTOPEA_ORIGIN = /^https:\/\/(www\.)?photopea\.com$/i;

  /**
   * True when the page is framed by photopea.com. location.ancestorOrigins (Chrome, Safari)
   * works at load time; document.referrer (Firefox) only with `withDom`, i.e. after boot:
   * nothing may touch the DOM while the scripts load.
   */
  function framedByPhotopea(withDom) {
    var framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { framed = true; }
    if (!framed) return false;
    try {
      var ao = window.location && window.location.ancestorOrigins;
      if (ao && ao.length) return PHOTOPEA_ORIGIN.test(String(ao[0]));
    } catch (e) { /* ignore */ }
    if (!withDom) return false;
    try {
      var m = /^https?:\/\/[^/?#]+/i.exec(document.referrer || '');
      return !!(m && PHOTOPEA_ORIGIN.test(m[0]));
    } catch (e) { return false; }
  }

  function detectKind(withDom) {
    if (hasUxpHost()) return 'photoshop';
    var q = query('host');
    if (q === 'photoshop' || q === 'ps') return 'photoshop';
    if (q === 'photopea' || q === 'pp') return 'photopea';
    if (q === 'blender') return 'blender';
    if (q === 'craft') return 'craft';
    return framedByPhotopea(withDom) ? 'photopea' : 'browser';
  }
  H.kind = detectKind(false);
  H.isMock = false;
  H.info = null;
  H.settings = {};

  /** Re-runs host detection (call at boot, before building host-specific UI). */
  H.detect = function () {
    if (!initPromise) H.kind = detectKind(true);
    if (H.kind === 'photoshop') listen();
    return H.kind;
  };

  // ---------------------------------------------------------------------------
  // Status channel (plugin cfx:status messages + local progress)
  // ---------------------------------------------------------------------------
  var statusFns = [];
  H.onStatus = function (fn) {
    statusFns.push(fn);
    return function () { var i = statusFns.indexOf(fn); if (i >= 0) statusFns.splice(i, 1); };
  };
  function emitStatus(s) {
    statusFns.slice().forEach(function (fn) {
      try { fn(s); } catch (e) { if (window.console) console.error(e); }
    });
  }
  H.emitStatus = emitStatus;

  // ---------------------------------------------------------------------------
  // Base64 helpers (atob/btoa are native in browsers and WKWebView)
  // ---------------------------------------------------------------------------
  function b64ToBytes(str) {
    if (typeof str !== 'string') return new Uint8Array(0);
    if (typeof window.atob === 'function') {
      var bin = window.atob(str.replace(/[^A-Za-z0-9+/=]/g, ''));
      var n = bin.length, out = new Uint8Array(n);
      for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return LS.lut.base64ToBytes(str);
  }
  function bytesToB64(bytes) {
    if (typeof window.btoa !== 'function') return LS.lut.bytesToBase64(bytes);
    var parts = [], CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray ? bytes.subarray(i, i + CH) : bytes.slice(i, i + CH)));
    }
    return window.btoa(parts.join(''));
  }
  H.b64ToBytes = b64ToBytes;
  H.bytesToB64 = bytesToB64;

  function blobToBytes(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(new Uint8Array(fr.result)); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read data')); };
      fr.readAsArrayBuffer(blob);
    });
  }
  H.blobToBytes = blobToBytes;

  // ---------------------------------------------------------------------------
  // Browser implementations
  // ---------------------------------------------------------------------------
  var memStore = Object.create(null);

  /** The value of `key`, or null for anything missing or unreadable (a value kept only in memory counts). */
  function lsGet(key) {
    try {
      var s = window.localStorage.getItem(key);
      if (s === null || s === undefined) return memStore[key] === undefined ? null : memStore[key];
      return JSON.parse(s);
    } catch (e) {
      return memStore[key] === undefined ? null : memStore[key];
    }
  }
  /**
   * What localStorage holds under `key`, telling "nothing saved" from "can't read":
   * { state: 'ok', value, raw } · { state: 'absent' } · { state: 'blocked' } (the browser refuses
   * storage on this page: the localStorage getter or getItem throws, as in a third-party frame
   * with blocked site data) · { state: 'unreadable', raw } (the stored text is not JSON). raw is
   * the stored text. Values kept only in memory don't count: they are not stored.
   */
  function lsRead(key) {
    var s;
    try { s = window.localStorage.getItem(key); } catch (e) { return { state: 'blocked', value: null, raw: null }; }
    if (s === null || s === undefined) return { state: 'absent', value: null, raw: null };
    try { return { state: 'ok', value: JSON.parse(s), raw: s }; } catch (e) { return { state: 'unreadable', value: null, raw: s }; }
  }
  /**
   * Returns true when the value reached localStorage, false when it is only kept in memory.
   * Throws when storage is full (the error has quota: true).
   */
  function lsSet(key, value) {
    var s = JSON.stringify(value === undefined ? null : value);
    try {
      window.localStorage.setItem(key, s);
      delete memStore[key];
      return true;
    } catch (e) {
      memStore[key] = JSON.parse(s);
      var quota = e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014);
      if (quota) {
        var full = new Error('Browser storage is full — the data could not be saved permanently.');
        full.quota = true;
        throw full;
      }
      return false;
    }
  }

  /** Reads a File into { name, text } or { name, bytes } (+ file, type). */
  function readFile(file, binary) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var r = { name: file.name, type: file.type || '', size: file.size, file: file };
        if (binary) r.bytes = new Uint8Array(fr.result); else r.text = String(fr.result);
        resolve(r);
      };
      fr.onerror = function () { reject(fr.error || new Error('Could not read ' + file.name)); };
      if (binary) fr.readAsArrayBuffer(file); else fr.readAsText(file);
    });
  }
  H.readFile = readFile;

  /**
   * Opens the browser file chooser. Must be called synchronously from a user
   * gesture (click/keydown handler) or browsers block the dialog.
   * opts.raw: resolve with the File itself ({ name, type, size, file }) without reading it.
   */
  function browserOpenFile(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      if (opts.accept) input.accept = [].concat(opts.accept).join(',');
      input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(input);
      var done = false, focusTimer = null;
      function finish(v) {
        if (done) return;
        done = true;
        window.removeEventListener('focus', onFocus, true);
        if (focusTimer) clearTimeout(focusTimer);
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(v);
      }
      // Fallback for engines without the 'cancel' event: the window regains focus
      // when the dialog closes; if no file arrived shortly after, treat it as cancel.
      function onFocus() {
        if (focusTimer) clearTimeout(focusTimer);
        focusTimer = setTimeout(function () { if (!done && !(input.files && input.files.length)) finish(null); }, 1500);
      }
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) { finish(null); return; }
        if (opts.raw) { finish({ name: f.name, type: f.type || '', size: f.size, file: f }); return; }
        readFile(f, !!opts.binary).then(finish, function (err) {
          if (window.console) console.error(err);
          finish(null);
        });
      });
      input.addEventListener('cancel', function () { finish(null); });
      window.addEventListener('focus', onFocus, true);
      input.click();
    });
  }

  function browserSaveFile(opts) {
    opts = opts || {};
    try {
      var blob = opts.blob || new Blob([opts.bytes || (opts.text === undefined ? '' : opts.text)], { type: opts.mime || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = opts.name || 'download';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
        if (a.parentNode) a.parentNode.removeChild(a);
      }, 60000);
      return Promise.resolve(true);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  // ---------------------------------------------------------------------------
  // Photoshop transport
  // ---------------------------------------------------------------------------
  var rpcSeq = 0, midSeq = 0;
  var rpcPending = Object.create(null);
  var listening = false;
  var gotPluginMessage = false;
  var sessionTag = Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

  /** Sends a protocol message (an object: the bridge JSON-stringifies it). */
  function post(msg) {
    midSeq += 1;
    msg.mid = 'm' + sessionTag + '_' + midSeq;
    if (hasUxpHost()) { window.uxpHost.postMessage(msg); return; }
    if (window.parent && window.parent !== window) { window.parent.postMessage(msg, '*'); return; }
    throw new Error('No Photoshop host connection');
  }
  H.post = post;

  function request(method, params, timeoutMs) {
    return new Promise(function (resolve, reject) {
      rpcSeq += 1;
      var id = 'r' + sessionTag + '_' + rpcSeq;
      var timer = setTimeout(function () {
        if (!rpcPending[id]) return;
        delete rpcPending[id];
        reject(new Error('Photoshop did not answer "' + method + '" in time'));
      }, timeoutMs || 15000);
      rpcPending[id] = { resolve: resolve, reject: reject, timer: timer, method: method };
      try {
        post({ type: 'cfx:request', id: id, method: method, params: params || {} });
      } catch (e) {
        clearTimeout(timer);
        delete rpcPending[id];
        reject(e);
      }
    });
  }
  H.request = request;

  function onResponse(msg) {
    var p = rpcPending[msg.id];
    if (!p) return;
    delete rpcPending[msg.id];
    delete rpcParts[msg.id];
    clearTimeout(p.timer);
    if (msg.error) {
      var text = typeof msg.error === 'string' ? msg.error : (msg.error.message || 'Request failed');
      p.reject(new Error(text));
    } else {
      p.resolve(msg.result === undefined ? null : msg.result);
    }
  }

  /**
   * A large answer (a look file with baked LUTs is megabytes) comes as cfx:response-chunk
   * messages { id, index, count, data }: slices of the JSON text of one cfx:response. Once all
   * have arrived they are joined in index order and handled as that response.
   */
  var rpcParts = Object.create(null); // id -> { count, list, received }
  function onResponseChunk(msg) {
    var id = msg.id, count = msg.count | 0, i = msg.index | 0;
    for (var k in rpcParts) if (!rpcPending[k]) delete rpcParts[k]; // requests that timed out
    if (typeof id !== 'string' || !rpcPending[id] || count <= 0 || i < 0 || i >= count || typeof msg.data !== 'string') return;
    var parts = rpcParts[id];
    if (!parts || parts.count !== count) parts = rpcParts[id] = { count: count, list: new Array(count), received: 0 };
    if (parts.list[i] !== undefined) return; // a second copy
    parts.list[i] = msg.data;
    parts.received += 1;
    if (parts.received < count) return;
    delete rpcParts[id];
    var res = null;
    try { res = JSON.parse(parts.list.join('')); } catch (e) { res = null; }
    if (!res || typeof res !== 'object') res = { error: 'The answer from Photoshop arrived damaged (' + count + ' parts).' };
    res.id = id;
    onResponse(res);
  }

  // --- init handshake + image assembly --------------------------------------
  var boot = null; // { resolve, reject, msg, parts, received, expected, earlyChunks, done, timers }

  function clearBootTimers() {
    if (!boot) return;
    if (boot.helloTimer) clearTimeout(boot.helloTimer);
    if (boot.initTimer) clearTimeout(boot.initTimer);
    if (boot.stallTimer) clearTimeout(boot.stallTimer);
    boot.helloTimer = boot.initTimer = boot.stallTimer = null;
  }

  function failBoot(err) {
    if (!boot || boot.done) return;
    boot.done = true;
    clearBootTimers();
    emitStatus({ text: '', busy: false, phase: 'init' });
    boot.reject(err);
  }

  function finishBoot(image) {
    if (!boot || boot.done) return;
    boot.done = true;
    clearBootTimers();
    var m = boot.msg || {};
    H.info = m.info || null;
    H.settings = m.settings || {};
    emitStatus({ text: '', busy: false, phase: 'init' });
    boot.resolve({ info: m.info || {}, look: m.look || null, settings: m.settings || {}, image: image });
  }

  function armStall() {
    if (boot.stallTimer) clearTimeout(boot.stallTimer);
    boot.stallTimer = setTimeout(function () {
      failBoot(new Error('The image transfer from Photoshop stalled (' + boot.received + ' of ' + boot.expected + ' parts received).'));
    }, 30000);
  }

  /** Decodes the received base64 slices: concatenated in index order (protocol), or per slice if padded. */
  function decodeParts(parts) {
    var paddedInside = false;
    for (var i = 0; i < parts.length - 1; i++) if (parts[i].indexOf('=') >= 0) { paddedInside = true; break; }
    if (!paddedInside) return [b64ToBytes(parts.join(''))];
    return parts.map(b64ToBytes); // tolerate plugins that encode each slice separately
  }

  function assemble() {
    var img = boot.msg.image, w = img.width | 0, hgt = img.height | 0;
    var need = w * hgt * 4, total = 0, i;
    var arrays;
    try {
      arrays = decodeParts(boot.parts);
    } catch (e) {
      failBoot(new Error('Could not decode the image sent by Photoshop: ' + (e && e.message)));
      return;
    }
    boot.parts = null;
    for (i = 0; i < arrays.length; i++) total += arrays[i].length;
    var data = new Uint8ClampedArray(need);
    var off = 0;
    for (i = 0; i < arrays.length && off < need; i++) {
      var p = arrays[i];
      var take = Math.min(p.length, need - off);
      data.set(take === p.length ? p : p.subarray(0, take), off);
      off += take;
    }
    if (total !== need && window.console) console.warn('[ChimeraFX] image size mismatch: expected ' + need + ' bytes, got ' + total);
    if (off < need) { for (i = off - (off % 4) + 3; i < need; i += 4) data[i] = 255; }
    finishBoot({ width: w, height: hgt, data: data });
  }

  function acceptChunk(msg) {
    var i = msg.index | 0;
    if (i < 0 || i >= boot.expected || boot.parts[i] !== undefined) return;
    var d = msg.data;
    if (typeof d !== 'string') {
      // Not per protocol, but accept plain byte arrays defensively.
      d = d && d.length !== undefined ? bytesToB64(Uint8Array.from(d)) : '';
    }
    boot.parts[i] = d;
    boot.received += 1;
    armStall();
    var frac = boot.received / boot.expected;
    emitStatus({ text: 'Receiving image from Photoshop… ' + Math.round(frac * 100) + '%', busy: true, progress: frac, phase: 'init' });
    if (boot.received === boot.expected) {
      emitStatus({ text: 'Decoding image…', busy: true, progress: 1, phase: 'init' });
      assemble();
    }
  }

  function onInit(msg) {
    if (!boot || boot.done) return;           // duplicate init after completion (e.g. a re-sent hello): ignore
    if (boot.msg) {
      var a = boot.msg.image || {}, b = msg.image || {};
      if (a.width === b.width && a.height === b.height && a.chunks === b.chunks) return; // same transfer announced twice
    }
    boot.msg = msg;
    if (boot.helloTimer) { clearTimeout(boot.helloTimer); boot.helloTimer = null; }
    if (boot.initTimer) { clearTimeout(boot.initTimer); boot.initTimer = null; }
    var img = msg.image;
    var n = img ? (img.chunks | 0) : 0;
    if (img && img.format && img.format !== 'rgba8' && window.console) console.warn('[ChimeraFX] unexpected image format ' + img.format);
    if (!img || !(img.width > 0) || !(img.height > 0) || n <= 0) { finishBoot(null); return; }
    boot.expected = n;
    boot.parts = new Array(n);
    boot.received = 0;
    emitStatus({ text: 'Receiving image from Photoshop… 0%', busy: true, progress: 0, phase: 'init' });
    armStall();
    var early = boot.earlyChunks || [];
    boot.earlyChunks = [];
    for (var i = 0; i < early.length && !boot.done; i++) acceptChunk(early[i]);
  }

  function onChunk(msg) {
    if (!boot || boot.done) return;
    if (!boot.msg) { boot.earlyChunks.push(msg); return; }
    acceptChunk(msg);
  }

  function onMessage(e) {
    // No e.source filtering: UXP's WebView does not document what `source` holds for
    // plugin messages, and nothing else can post into it. Only well-formed cfx:* messages count.
    var msg = e.data;
    for (var k = 0; k < 2 && typeof msg === 'string'; k++) { // object, JSON string, or double-encoded JSON
      if (msg.indexOf('cfx:') < 0) return;
      try { msg = JSON.parse(msg); } catch (err) { return; }
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || msg.type.indexOf('cfx:') !== 0) return;
    switch (msg.type) {
      case 'cfx:init': gotPluginMessage = true; onInit(msg); break;
      case 'cfx:image-chunk': gotPluginMessage = true; onChunk(msg); break;
      case 'cfx:response': gotPluginMessage = true; onResponse(msg); break;
      case 'cfx:response-chunk': gotPluginMessage = true; onResponseChunk(msg); break;
      case 'cfx:status':
        gotPluginMessage = true;
        emitStatus({ text: msg.text ? String(msg.text) : '', busy: !!msg.busy, progress: typeof msg.progress === 'number' ? msg.progress : undefined, phase: 'host' });
        break;
      default: break; // our own outgoing types echoed back (framed test harnesses), or future messages
    }
  }

  function listen() {
    if (listening) return;
    listening = true;
    window.addEventListener('message', onMessage, false);
  }

  function photoshopInit() {
    listen();
    return new Promise(function (resolve, reject) {
      boot = { resolve: resolve, reject: reject, msg: null, parts: null, received: 0, expected: 0, earlyChunks: [], done: false };
      var sends = 0, delays = [1500, 2500, 4000, 6000, 9000];
      function hello() {
        if (boot.done || boot.msg) return;
        sends += 1;
        try {
          post({ type: 'cfx:hello', version: PROTOCOL_VERSION, ui: (LS && LS.VERSION) || '0.0.0' });
        } catch (e) {
          failBoot(e);
          return;
        }
        // Re-send until the plugin answers (its listener may attach after the page loaded).
        // The plugin ignores hellos within 1 s of its last init, so retries never overlap.
        if (sends <= delays.length) {
          boot.helloTimer = setTimeout(function () {
            if (gotPluginMessage) return;
            // Framed without a real plugin (e.g. an embedding preview) and the parent stays silent:
            // fall back to the built-in mock so the Photoshop code path can still be exercised.
            if (!hasUxpHost() && sends >= 2) installMock();
            hello();
          }, delays[sends - 1]);
        }
      }
      emitStatus({ text: 'Connecting to Photoshop…', busy: true, phase: 'init' });
      boot.initTimer = setTimeout(function () {
        failBoot(new Error('No answer from the ChimeraFX plugin in Photoshop.'));
      }, 60000);
      hello();
    });
  }

  // ---------------------------------------------------------------------------
  // Built-in mock plugin (only for ?host=photoshop in a normal browser tab)
  // ---------------------------------------------------------------------------
  function installMock() {
    H.isMock = true;
    var MOCK_INFO = { docName: 'Mock Document.psd', layerName: 'Background copy', width: 4800, height: 2700, bitDepth: 16, mode: 'RGBColor', profile: 'sRGB IEC61966-2.1', reedit: false };
    var CHUNK = 1024 * 1024; // base64 characters per chunk, like the real plugin
    var seen = Object.create(null);
    function reply(m) { window.postMessage(m, '*'); }
    function later(fn, ms) { setTimeout(fn, ms || 0); }

    function sendImage() {
      var img = null;
      try {
        if (UI.sample && UI.sample.generate) img = UI.sample.generate(1600, 900);
      } catch (e) { img = null; }
      if (!img) {
        var w = 640, hh = 360, d = new Uint8ClampedArray(w * hh * 4);
        for (var y = 0; y < hh; y++) for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4; d[i] = 40 + x * 0.3; d[i + 1] = 60 + y * 0.4; d[i + 2] = 120; d[i + 3] = 255;
        }
        img = { width: w, height: hh, data: d };
      }
      var bytes = img.data instanceof Uint8Array ? img.data : new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.length);
      var b64 = bytesToB64(bytes);
      var chunks = Math.max(1, Math.ceil(b64.length / CHUNK));
      reply({
        type: 'cfx:init', info: MOCK_INFO, look: null,
        settings: { strengthMode: 'opacity', passLayers: false, lastLook: null, engineVersion: (LS && LS.VERSION) || '0.0.0', mock: true },
        image: { width: img.width, height: img.height, chunks: chunks, format: 'rgba8' }
      });
      var k = 0;
      (function next() {
        if (k >= chunks) return;
        reply({ type: 'cfx:image-chunk', index: k, data: b64.slice(k * CHUNK, (k + 1) * CHUNK) });
        k += 1;
        later(next, 10);
      })();
    }

    // Like the plugin: an answer whose JSON is over CHUNK characters goes as cfx:response-chunk
    // slices of that JSON (never splitting a surrogate pair), one per tick.
    function respond(m) {
      var json = JSON.stringify(m);
      if (json.length <= CHUNK) { reply(m); return; }
      var parts = [];
      for (var at = 0; at < json.length;) {
        var end = Math.min(json.length, at + CHUNK);
        if (end < json.length && /[\ud800-\udbff]/.test(json.charAt(end - 1))) end -= 1;
        parts.push(json.slice(at, end));
        at = end;
      }
      var k = 0;
      (function next() {
        if (k >= parts.length) return;
        reply({ type: 'cfx:response-chunk', id: m.id, index: k, count: parts.length, data: parts[k] });
        k += 1;
        later(next, 0);
      })();
    }

    function handleRequest(msg) {
      var p = msg.params || {};
      function ok(result) { respond({ type: 'cfx:response', id: msg.id, result: result }); }
      function fail(err) { respond({ type: 'cfx:response', id: msg.id, error: String(err && err.message || err) }); }
      switch (msg.method) {
        case 'storage.get': later(function () { ok(lsGet(MOCK_PREFIX + p.key)); }, 5); break;
        case 'storage.set':
          // Like browser mode: false when the browser refuses storage and the value is only kept
          // in memory; a full storage fails the request.
          try { var stored = lsSet(MOCK_PREFIX + p.key, p.value); later(function () { ok(stored); }, 5); } catch (e) { fail(e); }
          break;
        case 'file.open':
          // Synchronous so the browser still sees the user gesture.
          browserOpenFile({ accept: p.accept, binary: !!p.binary }).then(function (r) {
            if (!r) { ok(null); return; }
            ok(r.bytes ? { name: r.name, base64: bytesToB64(r.bytes) } : { name: r.name, text: r.text });
          }, fail);
          break;
        case 'file.save': {
          var data = p.text !== undefined ? p.text : (p.base64 ? b64ToBytes(p.base64) : '');
          browserSaveFile({ name: p.name, text: typeof data === 'string' ? data : undefined, bytes: typeof data === 'string' ? undefined : data, mime: p.mime })
            .then(function () { ok({ saved: true }); }, fail);
          break;
        }
        default: later(function () { fail('Unknown method ' + msg.method); }, 5);
      }
    }

    function simulateApply(msg) {
      var steps = 12, i = 0;
      var name = (msg.look && msg.look.name) || 'Look';
      (function tick() {
        if (i <= steps) {
          reply({ type: 'cfx:status', busy: true, progress: i / steps, text: 'Rendering “' + name + '” at ' + MOCK_INFO.width + '×' + MOCK_INFO.height + '… ' + Math.round(i / steps * 100) + '%' });
          i += 1;
          later(tick, 120);
        } else {
          var s = msg.look && typeof msg.look.strength === 'number' ? msg.look.strength : 1;
          if (msg.options && msg.options.passLayers && msg.look) {
            // Like the plugin: one layer per pass, the original above them at 100% − strength, Top on top.
            var n = LS.look.layerPasses(msg.look).length, top = LS.look.hasActiveTop(msg.look);
            reply({ type: 'cfx:status', busy: false, text: 'Mock host: applied “' + name + '” as ' + n + (n === 1 ? ' pass layer' : ' pass layers') +
              (s < 1 ? ', the original at ' + Math.round((1 - s) * 100) + '% above them for the ' + Math.round(s * 100) + '% strength' : '') +
              (top ? ' and a Top layer' : '') + '. Photoshop closes this window at this point.' });
            return;
          }
          // Like the plugin: baked (100%) in bake mode, or when tools in Top sit above a faded look.
          var baked = (msg.options && msg.options.strengthMode === 'bake') || (s < 1 && !!msg.look && LS.look.hasActiveTop(msg.look));
          var opacity = baked ? 100 : Math.round(s * 100);
          reply({ type: 'cfx:status', busy: false, text: 'Mock host: applied as layer “ChimeraFX · ' + name + '” at ' + opacity + '% opacity. Photoshop closes this window at this point.' });
        }
      })();
    }

    window.uxpHost = {
      __cfxMock: true,
      postMessage: function (raw) {
        var msg = raw;
        if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch (e) { return; } }
        if (!msg || !msg.type) return;
        if (msg.mid) { if (seen[msg.mid]) return; seen[msg.mid] = true; }
        if (msg.type === 'cfx:hello') later(sendImage, 120);
        else if (msg.type === 'cfx:request') handleRequest(msg);
        else if (msg.type === 'cfx:apply') later(function () { simulateApply(msg); }, 30);
        else if (msg.type === 'cfx:cancel') later(function () { reply({ type: 'cfx:status', busy: false, text: 'Mock host: cancelled. Photoshop closes this window at this point.' }); }, 30);
      }
    };
    if (window.console) console.info('[ChimeraFX] Photoshop mode without a plugin: using the built-in mock host.');
  }

  // ---------------------------------------------------------------------------
  // PNG codec (Photopea bridge)
  // ---------------------------------------------------------------------------
  // Photopea exchanges pixels only as encoded files: saveToOE('png') in, app.open(dataURL)
  // out. Coding PNG here keeps straight alpha exact (a canvas premultiplies it, which rounds
  // the colour of soft edges) and needs no DOM, so the bridge also runs headless in the
  // tests. zlib comes from CompressionStream / DecompressionStream ('deflate' is the RFC 1950
  // stream PNG uses); without them (old browsers) a canvas does the work.
  var PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  var PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }; // by colour type
  var crcTable = null;

  function crc32(buf, start, end) {
    var t = crcTable, c, i, k;
    if (!t) {
      t = crcTable = new Int32Array(256);
      for (i = 0; i < 256; i++) {
        c = i;
        for (k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[i] = c;
      }
    }
    c = -1;
    for (i = start; i < end; i++) c = t[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function readU32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function writeU32(b, i, v) { b[i] = (v >>> 24) & 255; b[i + 1] = (v >>> 16) & 255; b[i + 2] = (v >>> 8) & 255; b[i + 3] = v & 255; }

  function hasZlibStreams() {
    return typeof window.CompressionStream === 'function' && typeof window.DecompressionStream === 'function' &&
      typeof window.Blob === 'function' && typeof window.Response === 'function';
  }

  function zlib(bytes, compress) {
    var Ctor = compress ? window.CompressionStream : window.DecompressionStream;
    var stream = new window.Blob([bytes]).stream().pipeThrough(new Ctor('deflate'));
    return new window.Response(stream).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }

  function pngChunk(type, data) {
    var out = new Uint8Array(12 + data.length);
    writeU32(out, 0, data.length);
    for (var i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    writeU32(out, 8 + data.length, crc32(out, 4, 8 + data.length));
    return out;
  }

  /** RGBA8 (straight alpha) -> PNG bytes: 8-bit RGB when every pixel is opaque, else RGBA. */
  function pngEncode(rgba, w, h) {
    var n = w * h * 4, opaque = true, i;
    for (i = 3; i < n; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
    var bpp = opaque ? 3 : 4, stride = w * bpp;
    var raw = new Uint8Array((stride + 1) * h);
    var prev = new Uint8Array(stride), cur = new Uint8Array(stride), swap;
    for (var y = 0; y < h; y++) {
      var s = y * w * 4, o = y * (stride + 1), k;
      if (opaque) {
        for (k = 0; k < stride; k += 3, s += 4) { cur[k] = rgba[s]; cur[k + 1] = rgba[s + 1]; cur[k + 2] = rgba[s + 2]; }
      } else {
        for (k = 0; k < stride; k++) cur[k] = rgba[s + k];
      }
      raw[o++] = 4; // every row Paeth-filtered: a good fit for photographs
      for (k = 0; k < stride; k++) {
        var a = k >= bpp ? cur[k - bpp] : 0, b = prev[k], c = k >= bpp ? prev[k - bpp] : 0;
        var p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
        raw[o++] = (cur[k] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      swap = prev; prev = cur; cur = swap;
    }
    return zlib(raw, true).then(function (z) {
      var ihdr = new Uint8Array(13);
      writeU32(ihdr, 0, w);
      writeU32(ihdr, 4, h);
      ihdr[8] = 8;                // bit depth
      ihdr[9] = opaque ? 2 : 6;   // RGB / RGBA (compression, filter method, interlace stay 0)
      var parts = [new Uint8Array(PNG_SIG), pngChunk('IHDR', ihdr), pngChunk('IDAT', z), pngChunk('IEND', new Uint8Array(0))];
      var total = 0, off = 0, j;
      for (j = 0; j < parts.length; j++) total += parts[j].length;
      var out = new Uint8Array(total);
      for (j = 0; j < parts.length; j++) { out.set(parts[j], off); off += parts[j].length; }
      return out;
    });
  }

  /** PNG bytes -> { width, height, data: Uint8ClampedArray RGBA8 (straight alpha) }. Not interlaced. */
  function pngDecode(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input);
    var i;
    for (i = 0; i < 8; i++) if (b[i] !== PNG_SIG[i]) return Promise.reject(new Error('Not a PNG file.'));
    var pos = 8, hdr = null, plte = null, trns = null, idat = [], total = 0;
    while (pos + 12 <= b.length) {
      var len = readU32(b, pos), type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      var body = b.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') hdr = { w: readU32(body, 0), h: readU32(body, 4), depth: body[8], ctype: body[9], interlace: body[12] };
      else if (type === 'PLTE') plte = body;
      else if (type === 'tRNS') trns = body;
      else if (type === 'IDAT') { idat.push(body); total += body.length; }
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (!hdr || !PNG_CHANNELS[hdr.ctype] || [1, 2, 4, 8, 16].indexOf(hdr.depth) < 0 || hdr.interlace !== 0 ||
        !(hdr.w > 0 && hdr.h > 0) || (hdr.ctype === 3 && !plte)) {
      return Promise.reject(new Error('Unsupported PNG variant.'));
    }
    var z = new Uint8Array(total), off = 0;
    for (i = 0; i < idat.length; i++) { z.set(idat[i], off); off += idat[i].length; }
    return zlib(z, false).then(function (data) { return pngExpand(hdr, plte, trns, data); });
  }

  /** Undoes the row filters, then converts any colour type / bit depth to RGBA8. */
  function pngExpand(hdr, plte, trns, data) {
    var w = hdr.w, h = hdr.h, depth = hdr.depth, ct = hdr.ctype, ch = PNG_CHANNELS[ct];
    var bits = ch * depth, bpp = Math.max(1, bits >> 3), stride = Math.ceil(w * bits / 8);
    if (data.length < (stride + 1) * h) throw new Error('The PNG data is truncated.');
    var rows = new Uint8Array(stride * h);
    var pos = 0, y, k, o, up;
    for (y = 0; y < h; y++) {
      var f = data[pos++];
      o = y * stride; up = o - stride;
      if (f === 0) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k];
      } else if (f === 1) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (k >= bpp ? rows[o + k - bpp] : 0);
      } else if (f === 2) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (y ? rows[up + k] : 0);
      } else if (f === 3) {
        for (k = 0; k < stride; k++) rows[o + k] = data[pos + k] + (((k >= bpp ? rows[o + k - bpp] : 0) + (y ? rows[up + k] : 0)) >> 1);
      } else if (f === 4) {
        for (k = 0; k < stride; k++) {
          var a = k >= bpp ? rows[o + k - bpp] : 0, b = y ? rows[up + k] : 0, c = y && k >= bpp ? rows[up + k - bpp] : 0;
          var p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
          rows[o + k] = data[pos + k] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      } else {
        throw new Error('Corrupt PNG (row filter ' + f + ').');
      }
      pos += stride;
    }
    var out = new Uint8ClampedArray(w * h * 4);
    var maxv = depth === 16 ? 65535 : (1 << depth) - 1;
    var t0 = -1, t1 = -1, t2 = -1;
    if (trns && ct === 0 && trns.length >= 2) t0 = (trns[0] << 8) | trns[1];
    if (trns && ct === 2 && trns.length >= 6) { t0 = (trns[0] << 8) | trns[1]; t1 = (trns[2] << 8) | trns[3]; t2 = (trns[4] << 8) | trns[5]; }
    function sample(row, x, c) { // channel c of pixel x, at the file's depth
      if (depth === 8) return rows[row + x * ch + c];
      if (depth === 16) { var q = row + (x * ch + c) * 2; return (rows[q] << 8) | rows[q + 1]; }
      var bit = (x * ch + c) * depth;
      return (rows[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxv;
    }
    function to8(v) { return depth === 8 ? v : depth === 16 ? ((v + 128) / 257) | 0 : Math.round(v * 255 / maxv); }
    for (y = 0; y < h; y++) {
      var row = y * stride, di = y * w * 4;
      for (var x = 0; x < w; x++, di += 4) {
        var v0 = sample(row, x, 0);
        if (ct === 6) {
          out[di] = to8(v0); out[di + 1] = to8(sample(row, x, 1)); out[di + 2] = to8(sample(row, x, 2)); out[di + 3] = to8(sample(row, x, 3));
        } else if (ct === 2) {
          var v1 = sample(row, x, 1), v2 = sample(row, x, 2);
          out[di] = to8(v0); out[di + 1] = to8(v1); out[di + 2] = to8(v2);
          out[di + 3] = v0 === t0 && v1 === t1 && v2 === t2 ? 0 : 255;
        } else if (ct === 3) {
          var pi = v0 * 3;
          if (pi + 2 < plte.length) { out[di] = plte[pi]; out[di + 1] = plte[pi + 1]; out[di + 2] = plte[pi + 2]; }
          out[di + 3] = trns && v0 < trns.length ? trns[v0] : 255;
        } else if (ct === 4) {
          out[di] = out[di + 1] = out[di + 2] = to8(v0);
          out[di + 3] = to8(sample(row, x, 1));
        } else {
          out[di] = out[di + 1] = out[di + 2] = to8(v0);
          out[di + 3] = v0 === t0 ? 0 : 255;
        }
      }
    }
    return { width: w, height: h, data: out };
  }

  /** Canvas fallbacks: exact for opaque pixels (a canvas premultiplies alpha). */
  function canvasEncode(rgba, w, h) {
    return new Promise(function (resolve, reject) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      var id = ctx.createImageData(w, h);
      id.data.set(rgba);
      ctx.putImageData(id, 0, 0);
      c.toBlob(function (blob) {
        if (!blob) { reject(new Error('The browser could not encode the image.')); return; }
        blobToBytes(blob).then(resolve, reject);
      }, 'image/png');
    });
  }

  function canvasDecode(bytes) {
    var blob = new window.Blob([bytes], { type: 'image/png' });
    function draw(src, w, h) {
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0);
      return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
    }
    if (typeof window.createImageBitmap === 'function') {
      return window.createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).then(function (bmp) {
        var r = draw(bmp, bmp.width, bmp.height);
        if (bmp.close) bmp.close();
        return r;
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); try { resolve(draw(img, img.naturalWidth, img.naturalHeight)); } catch (e) { reject(e); } };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('The image from Photopea could not be decoded.')); };
      img.src = url;
    });
  }

  H.png = {
    /** encode(rgba, width, height) -> Promise<Uint8Array> */
    encode: function (rgba, w, h) { return hasZlibStreams() ? pngEncode(rgba, w, h) : canvasEncode(rgba, w, h); },
    /** decode(bytes | ArrayBuffer) -> Promise<{ width, height, data }>; interlaced files go through a canvas */
    decode: function (bytes) {
      if (!hasZlibStreams()) return canvasDecode(bytes);
      return pngDecode(bytes).catch(function (err) {
        if (typeof window.createImageBitmap !== 'function' && typeof window.Image !== 'function') throw err;
        return canvasDecode(bytes);
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Photopea host (docs/PHOTOPEA.md)
  // ---------------------------------------------------------------------------
  // Script rules (verified against Photopea's script runner, built 2026-12-03): it is its own
  // interpreter for a subset of JavaScript. A native error (say, reading a property of
  // nothing) ends the script without 'done' and without reaching a try/catch, so scripts check
  // before they touch. There is no `throw` and `||` does not short-circuit. Every access to a
  // document or layer returns a new wrapper object: compare ids, never objects. A variable
  // that holds null is not assigned in place, and `a.b++` / `a[i] = v` misbehave, so the
  // scripts start variables at 0 and assign members by name. Lines starting with '#' are
  // dropped: every script is one line. Names start with "c" (no clash with Photopea's globals).
  var PP_PREFS_KEY = 'chimerafx.photopea'; // { allLayers }
  var PP_LAYER_PREFIX = 'ChimeraFX · ';    // the same layer name as the Photoshop plugin
  var PP_MAX_PIXELS = 40e6;                // like images opened in the browser
  // Timeouts in ms (UI.host.photopea.timing; the tests shorten them).
  var PP_TIMING = {
    start: 20000,                          // until Photopea starts a script
    run: 300000,                           // until it finishes one (saveToOE of a large document)
    land: 120000,                          // until a placed image shows up as a layer
    poll: 200,                             // between "has it landed?" checks
    handshake: [2500, 4000, 6000, 8000, 12000] // first contact, retried while a framing page starts Photopea
  };

  var pp = {
    seq: 0,
    queue: [],      // requests waiting to be sent
    current: null,  // the request Photopea is working on (one at a time)
    listening: false,
    target: null,   // where the Studio's image came from: Apply goes there
    job: null,      // the running Apply: { cancelled, sent, task }
    prefs: null,
    fit: null       // the panel's hidden edges and the padding that keeps the Studio in view (ppWatchVisible)
  };

  function ppPrefs() {
    if (!pp.prefs) {
      var p = lsGet(PP_PREFS_KEY);
      pp.prefs = { allLayers: !!(p && p.allLayers) };
    }
    return pp.prefs;
  }

  /** A string literal for a Photopea script: JSON quoting with every non-ASCII character escaped. */
  function ppQuote(s) {
    return JSON.stringify(String(s)).replace(/[\u007f-\uffff]/g, function (chr) {
      return '\\u' + ('000' + chr.charCodeAt(0).toString(16)).slice(-4);
    });
  }
  function ppNum(v) { v = Number(v); return isFinite(v) ? String(Math.round(v)) : '0'; }

  function ppPost(data) {
    var parent = null;
    try { parent = window.parent; } catch (e) { parent = null; }
    if (!parent || parent === window) throw new Error('ChimeraFX Studio is not running inside Photopea: open it with the ChimeraFX button in Photopea’s plugin bar.');
    parent.postMessage(data, '*');
  }

  function isArrayBuffer(v) { return Object.prototype.toString.call(v) === '[object ArrayBuffer]'; }

  function ppListen() {
    if (pp.listening) return;
    pp.listening = true;
    window.addEventListener('message', ppOnMessage, false);
  }

  /**
   * Photopea sends every reply to every plugin frame. Ours are tagged 'cfx:<nonce>:' and come
   * as one run: b (begin), d:<json> (data) and files, e:<code> (failure), z (end), then the
   * sentinel s. 'done', other plugins' echoes and files outside our b…z run are ignored.
   */
  function ppOnMessage(e) {
    if (!e || e.source !== window.parent) return; // only the frame that hosts us speaks for Photopea
    var req = pp.current, d = e.data;
    if (!req || req.done) return;
    if (typeof d === 'string') {
      if (d.slice(0, req.tag.length) !== req.tag) return;
      var kind = d.charAt(req.tag.length), payload = d.slice(req.tag.length + 2);
      if (kind === 'b') {
        req.begun = true;
        ppArm(req, req.opts.runTimeout || PP_TIMING.run, false);
        return;
      }
      if (!req.begun) return;
      if (kind === 'd') {
        var v;
        try { v = JSON.parse(payload); } catch (err) { ppSettle(req, new Error('Photopea sent data ChimeraFX could not read.')); return; }
        req.data.push(v);
      } else if (kind === 'e') {
        ppSettle(req, ppError(payload, req.opts.target));
      } else if (kind === 'z') {
        ppSettle(req, null);
      } else if (kind === 's') {
        // Photopea runs scripts in order: the sentinel overtaking 'z' means the script died.
        ppSettle(req, new Error('Photopea could not ' + (req.opts.what || 'run ChimeraFX’s script') + ' (its script stopped with an error).'));
      }
      return;
    }
    if (isArrayBuffer(d) && req.begun) req.files.push(d);
  }

  function ppError(code, t) {
    var doc = t ? '“' + t.name + '”' : 'The document';
    switch (code) {
      case 'docgone': return new Error(doc + ' is no longer open in Photopea, or it was renamed or resized. Click Reload to read the current document.');
      case 'layergone': return new Error('The layer “' + (t && t.layerName) + '” is no longer in ' + doc + '. Click Reload to read the current layer.');
      case 'placedgone': return new Error('Photopea added the layer, but ChimeraFX could not find it again to name it.');
      default: return new Error('Photopea: ' + code);
    }
  }

  function ppArm(req, ms, starting) {
    if (req.timer) clearTimeout(req.timer);
    req.timer = setTimeout(function () {
      var err = new Error(starting ? 'Photopea did not answer.' : 'Photopea did not finish in time (' + (req.opts.what || 'script') + ').');
      err.notStarted = starting;
      ppSettle(req, err);
    }, ms);
  }

  function ppSettle(req, err) {
    if (req.done) return;
    req.done = true;
    if (req.timer) clearTimeout(req.timer);
    req.timer = null;
    if (pp.current === req) pp.current = null;
    if (err) req.reject(err); else req.resolve({ data: req.data, files: req.files });
    ppNext();
  }

  function ppNext() {
    if (pp.current || !pp.queue.length) return;
    var req = pp.current = pp.queue.shift();
    pp.seq += 1;
    req.tag = 'cfx:' + sessionTag + 'p' + pp.seq + ':';
    var out = {
      data: function (expr) { return 'app.echoToOE(' + ppQuote(req.tag + 'd:') + '+JSON.stringify(' + expr + '));'; },
      fail: function (code) { return 'app.echoToOE(' + ppQuote(req.tag + 'e:' + code) + ');'; }
    };
    var script;
    try {
      script = 'app.echoToOE(' + ppQuote(req.tag + 'b') + ');try{' + req.build(out) + '}catch(cE){app.echoToOE(' + ppQuote(req.tag + 'e:') +
        '+String(cE&&cE.message?cE.message:cE));}app.echoToOE(' + ppQuote(req.tag + 'z') + ');';
      ppListen();
      ppArm(req, req.opts.timeout || PP_TIMING.start, true);
      ppPost(script);
      ppPost('app.echoToOE(' + ppQuote(req.tag + 's') + ');');
    } catch (e) {
      ppSettle(req, e);
    }
  }

  /**
   * Runs one script in Photopea; requests queue up and run one at a time. build(out) returns
   * the script body: out.data(expr) sends JSON back, out.fail(code) reports a known failure.
   * opts: { what (for messages), target (for messages), timeout (to start), runTimeout }.
   * Resolves { data: [values], files: [ArrayBuffer] }.
   */
  function ppRequest(build, opts) {
    return new Promise(function (resolve, reject) {
      pp.queue.push({ build: build, opts: opts || {}, resolve: resolve, reject: reject, data: [], files: [], begun: false, done: false, timer: null });
      ppNext();
    });
  }

  // --- scripts ---------------------------------------------------------------
  var PPS = {
    /** Runs `each` for every layer (cX) of document `doc`, groups included, top-down. */
    walk: function (doc, each) {
      return 'var cS=[' + doc + '.layers];while(cS.length>0){var cA=cS.pop();for(var cJ=0;cJ<cA.length;cJ++){var cX=cA[cJ];' + each +
        'if(cX.typename=="LayerSet"){var cK=cX.layers;if(cK)cS.push(cK);}}}';
    },
    /** cD = the target document, or 0 when it is gone (matched by name, size and source). */
    findDoc: function (t) {
      return 'var cD=0;var cN=app.documents.length;for(var cI=0;cI<cN;cI++){var cC=app.documents[cI];' +
        'if(cC.name==' + ppQuote(t.name) + '&&cC.width==' + ppNum(t.w) + '&&cC.height==' + ppNum(t.h) + '&&String(cC.source)==' + ppQuote(t.src) + '){' +
        'if(cD==0)cD=cC;if(cI==' + ppNum(t.index) + ')cD=cC;}}';
    },
    /** The active document and layer: { docs, doc: { name, w, h, res, src, index, count, maxId, layer } | 0 }. */
    info: function (o) {
      return 'var r={docs:app.documents.length,doc:0};if(r.docs>0){var cD=app.activeDocument;' +
        'var q={name:cD.name,w:cD.width,h:cD.height,res:cD.resolution,src:String(cD.source),index:-1,count:0,maxId:0,layer:0};' +
        'for(var cI=0;cI<r.docs;cI++){var cC=app.documents[cI];if(q.index<0&&cC.name==q.name&&cC.width==q.w&&cC.height==q.h&&String(cC.source)==q.src)q.index=cI;}' +
        PPS.walk('cD', 'q.count=q.count+1;if(cX.id>q.maxId)q.maxId=cX.id;') +
        'var cL=cD.activeLayer;if(cL.selected){var cB=cL.bounds;q.layer={name:cL.name,id:cL.id,type:cL.typename,kind:cL.kind,' +
        'bg:cL.isBackgroundLayer,visible:cL.visible,grouped:cL.grouped,bounds:[cB[0].value,cB[1].value,cB[2].value,cB[3].value]};}' +
        'r.doc=q;}' + o.data('r');
    },
    /** saveToOE of the whole document: everything visible. */
    readComposite: function (o, t) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;cD.saveToOE("png");' + o.data('1') + '}';
    },
    /**
     * One layer alone: duplicated into a temporary transparent document of the same size
     * (so it keeps its place on the canvas), at 100% opacity in Normal mode, exported, closed.
     * The user's document and its history are left as they were.
     */
    readLayer: function (o, t) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;' +
        PPS.walk('cD', 'if(cX.id==' + ppNum(t.layerId) + ')cL=cX;') +
        'if(cL==0){' + o.fail('layergone') + '}else{var cT=app.documents.add(cD.width,cD.height,cD.resolution,"ChimeraFX");' +
        'app.activeDocument=cD;cL.duplicate(cT);app.activeDocument=cT;var cY=cT.layers[0];' +
        'cY.visible=true;cY.opacity=100;cY.fillOpacity=100;cY.blendMode="norm";if(cY.grouped)cY.grouped=false;' +
        'cT.saveToOE("png");cT.close();app.activeDocument=cD;' + o.data('1') + '}}';
    },
    /**
     * Places the PNG as a smart object (Photopea's own gallery plugin does the same) above the
     * source layer (above the last layer ChimeraFX made from it, so passes stack upwards), or
     * above the top layer for all visible layers. Loading is asynchronous: returns { maxId }
     * so the new layer can be recognised by its id.
     */
    place: function (o, t, dataUrl) {
      // Goes into the script between plain quotes (no JSON pass over tens of megabytes): base64 only.
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) throw new Error('Not a PNG data URL.');
      var layer = t.mode === 'layer';
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;var cP=0;var cM=0;' +
        PPS.walk('cD', 'if(cX.id>cM)cM=cX.id;' + (layer ? 'if(cX.id==' + ppNum(t.layerId) + ')cL=cX;if(cX.id==' + ppNum(t.lastId || -1) + ')cP=cX;' : '')) +
        (layer ? 'if(cL==0){' + o.fail('layergone') + '}else{if(cP==0)cD.activeLayer=cL;else cD.activeLayer=cP;' : '{cD.activeLayer=cD.layers[0];') +
        'app.open("' + dataUrl + '",null,true);' + o.data('{maxId:cM}') + '}}';
    },
    /** { id } of the newest layer above maxId, 0 while Photopea is still loading it. */
    landed: function (o, t, maxId) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{var cM=0;' +
        PPS.walk('cD', 'if(cX.id>' + ppNum(maxId) + '&&cX.id>cM)cM=cX.id;') + o.data('{id:cM}') + '}';
    },
    /** Rasterizes, (top) moves, names, sets the opacity and clips the placed layer. */
    finish: function (o, t, id, name, opacity, clip) {
      return PPS.findDoc(t) + 'if(cD==0){' + o.fail('docgone') + '}else{app.activeDocument=cD;var cL=0;' +
        PPS.walk('cD', 'if(cX.id==' + ppNum(id) + ')cL=cX;') +
        'if(cL==0){' + o.fail('placedgone') + '}else{cD.activeLayer=cL;if(cL.kind==1)cL.rasterize();' +
        (t.mode === 'layer' ? '' : 'if(cD.layers[0].id!=' + ppNum(id) + ')cL.move(cD.layers[0],ElementPlacement.PLACEBEFORE);') +
        'cL.name=' + ppQuote(name) + ';cL.opacity=' + ppNum(opacity) + ';' + (clip ? 'if(!cL.grouped)cL.grouped=true;' : '') +
        o.data('{id:cL.id,name:cL.name,opacity:cL.opacity,grouped:cL.grouped,kind:cL.kind}') + '}}';
    }
  };

  // --- reading ---------------------------------------------------------------
  /** The first request, retried while a framing page may still be starting Photopea. */
  function ppHandshake() {
    var waits = PP_TIMING.handshake, attempt = 0;
    function once() {
      return ppRequest(PPS.info, { what: 'read the document', timeout: waits[attempt], runTimeout: 30000 }).catch(function (err) {
        if (err && err.notStarted && attempt < waits.length - 1) { attempt += 1; return once(); }
        if (err && err.notStarted) throw new Error('Photopea did not answer. Open ChimeraFX with the ChimeraFX button in Photopea’s plugin bar.');
        throw err;
      });
    }
    return once();
  }

  /**
   * Reads what Apply will work on: the active layer alone when it is a pixel layer (or smart
   * object) with pixels, else (and with "Use all visible layers") everything visible.
   * Resolves { info, image: { width, height, data, full: true } | null }.
   */
  function ppLoad() {
    emitStatus({ text: 'Connecting to Photopea…', busy: true, phase: 'init' });
    return ppHandshake().then(function (r) {
      var res = r.data[0] || {}, d = res.doc;
      if (!res.docs || !d) {
        pp.target = null;
        H.info = { host: 'photopea', docName: '', layerName: '', noDocument: true };
        return { info: H.info, image: null };
      }
      if (!(d.w > 0 && d.h > 0)) throw new Error('Photopea reported an empty document.');
      if (d.w * d.h > PP_MAX_PIXELS) {
        throw new Error('“' + d.name + '” has ' + (d.w * d.h / 1e6).toFixed(1) + ' megapixels; ChimeraFX in Photopea works on documents up to ' +
          (PP_MAX_PIXELS / 1e6) + ' MP. Reduce it with Image › Image Size, then click Reload.');
      }
      var L = d.layer || null;
      var pixels = !!(L && L.type !== 'LayerSet' && (L.kind === 0 || L.kind === 1) && L.bounds &&
        L.bounds[2] > L.bounds[0] && L.bounds[3] > L.bounds[1]);
      var layerMode = pixels && !ppPrefs().allLayers;
      var t = {
        name: String(d.name), w: d.w, h: d.h, src: String(d.src), index: d.index | 0,
        mode: layerMode ? 'layer' : 'composite',
        layerId: layerMode ? L.id : 0, layerName: layerMode ? String(L.name) : '',
        clip: layerMode && !L.bg
      };
      // A visible layer that is the only one is its own composite: no temporary document needed.
      var direct = !layerMode || (d.count <= 1 && L.visible);
      emitStatus({ text: 'Reading “' + t.name + '”' + (layerMode ? ' › ' + t.layerName : '') + ' from Photopea…', busy: true, phase: 'init' });
      return ppRequest(function (o) { return direct ? PPS.readComposite(o, t) : PPS.readLayer(o, t); },
        { what: 'read the image', target: t, timeout: 60000 }).then(function (r2) {
        var file = r2.files[r2.files.length - 1];
        if (!file) throw new Error('Photopea sent no image.');
        emitStatus({ text: 'Decoding ' + t.w + ' × ' + t.h + '…', busy: true, phase: 'init' });
        return H.png.decode(file);
      }).then(function (img) {
        if (img.width !== t.w || img.height !== t.h) {
          throw new Error('Photopea sent a ' + img.width + ' × ' + img.height + ' image for a ' + t.w + ' × ' + t.h + ' document.');
        }
        var old = pp.target; // reading the same source again keeps stacking above its last pass
        if (old && old.lastId && old.mode === t.mode && old.layerId === t.layerId && old.name === t.name && old.src === t.src &&
            old.w === t.w && old.h === t.h) t.lastId = old.lastId;
        pp.target = t;
        H.info = {
          host: 'photopea', docName: t.name,
          layerName: layerMode ? t.layerName : (d.count <= 1 && L ? String(L.name) : 'All visible layers'),
          width: t.w, height: t.h, mode: t.mode, clipToSource: t.clip, reedit: false
        };
        emitStatus({ text: '', busy: false, phase: 'init' });
        return { info: H.info, image: { width: img.width, height: img.height, data: img.data, full: true } };
      });
    }).catch(function (err) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  // --- applying --------------------------------------------------------------
  function ppCancelled() { var e = new Error('Apply cancelled'); e.cancelled = true; return e; }

  function ppWaitForLayer(t, maxId) {
    var t0 = Date.now();
    return new Promise(function (resolve, reject) {
      (function poll() {
        ppRequest(function (o) { return PPS.landed(o, t, maxId); }, { what: 'find the new layer', target: t }).then(function (r) {
          var id = r.data[0] && r.data[0].id;
          if (id > 0) { resolve(id); return; }
          if (Date.now() - t0 > PP_TIMING.land) { reject(new Error('Photopea did not add the layer within ' + Math.round(PP_TIMING.land / 1000) + ' s.')); return; }
          emitStatus({ text: 'Photopea is adding the layer…', busy: true, progress: 0.95, phase: 'host' });
          setTimeout(poll, PP_TIMING.poll);
        }, reject);
      })();
    });
  }

  /**
   * Renders the look on the full-resolution image (the one read at init/reload), encodes it
   * and adds it to the document it came from as "ChimeraFX · <look>": above the source layer
   * and clipped to it, or at the top for all visible layers. Strength becomes the layer
   * opacity (options.strengthMode 'bake' renders it into the pixels instead).
   */
  function ppApply(look, options) {
    if (pp.job) return Promise.reject(new Error('An Apply is already running.'));
    var t = pp.target, R = UI.renderer;
    if (!t) return Promise.reject(new Error('There is no Photopea image to apply to. Open a document in Photopea, then click Reload.'));
    if (!R || !R.canExportFull || !R.canExportFull()) return Promise.reject(new Error('The full-resolution image from Photopea is not loaded. Click Reload.'));
    look = JSON.parse(JSON.stringify(look || {}));
    var bake = !!(options && options.strengthMode === 'bake');
    var strength = typeof look.strength === 'number' ? Math.max(0, Math.min(1, look.strength)) : 1;
    // Tools in Top sit above the strength blend, so a layer opacity would fade them too:
    // such a look bakes its strength into the pixels (the Photoshop plugin does the same).
    var topBake = !bake && strength < 1 && LS.look.hasActiveTop(look);
    if (topBake) bake = true;
    if (!bake) look.strength = 1;
    var opacity = bake ? 100 : Math.round(strength * 100);
    var name = PP_LAYER_PREFIX + (look.name || 'Look');
    var job = pp.job = { cancelled: false, sent: false, task: null };
    function status(text, p) { emitStatus({ text: text, busy: true, progress: p, phase: 'host' }); }
    function check() { if (job.cancelled) throw ppCancelled(); }
    status('Rendering “' + (look.name || 'Look') + '” at ' + t.w + ' × ' + t.h + '…', 0);
    job.task = R.exportFull(look, {
      onProgress: function (f, label) { status((label || 'Rendering') + '… ' + Math.round(f * 100) + '%', f * 0.8); }
    });
    return job.task.promise.then(function (res) {
      check();
      if (res.width !== t.w || res.height !== t.h) throw new Error('The image no longer matches the Photopea document. Click Reload.');
      var data = res.data;
      if (t.clip) { // clipped to its source: cover every pixel the source has, once
        for (var i = 3; i < data.length; i += 4) if (data[i] > 0) data[i] = 255;
      }
      status('Encoding the layer…', 0.82);
      return H.png.encode(data, res.width, res.height);
    }).then(function (png) {
      check();
      status('Sending the layer to Photopea…', 0.88);
      job.sent = true; // from here on Photopea has it: no more cancelling
      var url = 'data:image/png;base64,' + bytesToB64(png);
      return ppRequest(function (o) { return PPS.place(o, t, url); }, { what: 'add the layer', target: t, timeout: 60000 });
    }).then(function (r) {
      status('Photopea is adding the layer…', 0.92);
      return ppWaitForLayer(t, (r.data[0] && r.data[0].maxId) || 0);
    }).then(function (id) {
      status('Naming the layer…', 0.97);
      return ppRequest(function (o) { return PPS.finish(o, t, id, name, opacity, t.clip); }, { what: 'name the layer', target: t });
    }).then(function (r) {
      pp.job = null;
      var done = r.data[0] || {};
      if (done.id > 0 && t.mode === 'layer') t.lastId = done.id; // the next pass from this source goes above this one
      var pct = typeof done.opacity === 'number' ? Math.round(done.opacity) : opacity;
      emitStatus({ text: 'Added “' + name + '” to Photopea' + (bake ? '' : ' at ' + pct + '% opacity') + '.' +
        (topBake ? ' Its strength (' + Math.round(strength * 100) + '%) is baked into the pixels because tools in Top sit above it.' : ''), busy: false, phase: 'host' });
      return true;
    }, function (err) {
      pp.job = null;
      throw err;
    });
  }

  // --- the visible part of the panel -------------------------------------------
  // Photopea right-aligns a plugin's floating panel to its plugin bar and puts its top below
  // its toolbar, without keeping it inside its window, and the panel can't be dragged (seen in
  // Photopea 2026-12-04). In a window narrower than the panel needs, the panel's left side is
  // outside the window; in a short one, its bottom. IntersectionObserver measures a frame
  // against the top-level window even across origins, so two 1-px probes, one along the
  // panel's top edge and one down its right edge (the edges Photopea keeps in view), tell how
  // much is hidden. The Studio then pads itself into the part that shows, down to PP_FIT_MIN
  // (still usable there; below that the rest stays hidden on the left and at the bottom), and
  // centres its dialogs, the Apply progress and the toasts there too.
  var PP_FIT_MIN = { w: 860, h: 600 };
  var PP_FIT_STEPS = 500; // observer thresholds: a change of about 2 px is reported
  var PP_FIT_CSS =
    'html.pp-fit body,html.pp-fit .modal-back,html.pp-fit .busy-back,html.pp-fit .drop-overlay{' +
    'padding-left:var(--pp-fit-left,0px);padding-bottom:var(--pp-fit-bottom,0px);}' +
    'html.pp-fit .toasts{margin:0 0 var(--pp-fit-bottom,0px) calc(var(--pp-fit-left,0px) / 2);' +
    'max-width:calc(100vw - 32px - var(--pp-fit-left,0px));}';

  /** The padding { left, bottom } (whole px) that keeps the Studio in the visible part. */
  function ppFitPadding(hidden, vw, vh) {
    return {
      left: Math.max(0, Math.min(Math.ceil(hidden.left || 0), Math.floor(vw - PP_FIT_MIN.w))),
      bottom: Math.max(0, Math.min(Math.ceil(hidden.bottom || 0), Math.floor(vh - PP_FIT_MIN.h)))
    };
  }

  /**
   * Starts watching which part of the panel Photopea shows (once, inside Photopea only). Does
   * nothing without IntersectionObserver, so the DOM is never touched there.
   */
  function ppWatchVisible() {
    var IO = window.IntersectionObserver;
    if (pp.fit || typeof IO !== 'function') return;
    var framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { framed = true; }
    var doc = window.document, body = framed && doc && doc.body, root = body && doc.documentElement;
    if (!root) return;
    var fit = pp.fit = { hidden: { left: 0, bottom: 0 }, left: 0, bottom: 0 };
    var css = doc.createElement('style');
    css.textContent = PP_FIT_CSS;
    (doc.head || body).appendChild(css);
    function probe(style) {
      var d = doc.createElement('div');
      d.className = 'pp-probe';
      d.setAttribute('aria-hidden', 'true');
      d.style.cssText = 'position:fixed;pointer-events:none;opacity:0;' + style;
      body.appendChild(d);
      return d;
    }
    var across = probe('left:0;right:0;top:0;height:1px;');
    var down = probe('top:0;bottom:0;right:0;width:1px;');
    function apply() {
      var p = ppFitPadding(fit.hidden, window.innerWidth, window.innerHeight);
      if (p.left === fit.left && p.bottom === fit.bottom) return;
      fit.left = p.left;
      fit.bottom = p.bottom;
      // Everything is border-box (styles.css): the app shrinks into the visible part, and the
      // viewer and the panels follow their own size (ResizeObserver).
      root.style.setProperty('--pp-fit-left', p.left + 'px');
      root.style.setProperty('--pp-fit-bottom', p.bottom + 'px');
      root.classList.toggle('pp-fit', !!(p.left || p.bottom));
    }
    var steps = [];
    for (var i = 0; i <= PP_FIT_STEPS; i++) steps.push(i / PP_FIT_STEPS);
    var io = new IO(function (entries) {
      for (var k = 0; k < entries.length; k++) {
        var e = entries[k], b = e.boundingClientRect, r = e.intersectionRect;
        // Not showing at all (another tab of the panel group is in front): keep the last fit.
        if (!e.isIntersecting || !r || !(r.width > 0 && r.height > 0)) continue;
        if (e.target === across) fit.hidden.left = Math.max(0, r.left - b.left);
        else if (e.target === down) fit.hidden.bottom = Math.max(0, b.bottom - r.bottom);
      }
      apply();
    }, { threshold: steps });
    io.observe(across);
    io.observe(down);
    // A frame resized by Photopea leaves another minimum to keep (the observer reports the rest).
    window.addEventListener('resize', apply, false);
  }

  H.photopea = {
    LAYER_PREFIX: PP_LAYER_PREFIX,
    MAX_PIXELS: PP_MAX_PIXELS,
    timing: PP_TIMING,
    FIT_MIN: PP_FIT_MIN,
    /** The panel's hidden edges and the padding applied: { hidden: { left, bottom }, left, bottom } (null until watched). */
    fit: function () { return pp.fit ? JSON.parse(JSON.stringify(pp.fit)) : null; },
    /** "Use all visible layers" (saved): read the composite even when a pixel layer is active. */
    allLayers: function () { return ppPrefs().allLayers; },
    setAllLayers: function (on) {
      ppPrefs().allLayers = !!on;
      try { lsSet(PP_PREFS_KEY, pp.prefs); } catch (e) { /* kept for this session */ }
      return pp.prefs.allLayers;
    },
    /** For tests and debugging: what the bridge is doing. */
    state: function () {
      return {
        target: pp.target ? JSON.parse(JSON.stringify(pp.target)) : null,
        busy: !!pp.current, queued: pp.queue.length, applying: !!pp.job, listening: pp.listening
      };
    },
    /** Runs a raw script body (debugging): build(out) as for the internal requests. */
    request: function (build, opts) { return ppRequest(build, opts); }
  };

  // ---------------------------------------------------------------------------
  // Blender host (docs/BLENDER.md)
  // ---------------------------------------------------------------------------
  // The page comes from the add-on's server (same origin), so requests are plain fetches to
  // /api/…. The session token in the header is what lets this window, and only this one,
  // drive Blender: another page can't read it, and a cross-site request can't send the header
  // without a preflight the add-on never approves. A newer Edit Look… replaces the session;
  // this window's requests are then refused with a message saying so.
  var BL_HEADER = 'X-ChimeraFX-Session';
  // Timeouts in ms (UI.host.blender.timing; the tests shorten them).
  var BL_TIMING = {
    request: 30000,        // init, storage, the image
    apply: 300000,         // Blender renders the look at full size (cfx-render), then answers
    render: 3600000        // a preview render can take as long as the scene takes
  };
  var bl = { session: null, applying: false, rendering: false, requests: 0 };

  // Craft apps use the same server protocol through the ChimeraFX bridge (kind 'craft').
  var CRAFT_APPS = { photocraft: 'PhotoCraft', lightcraft: 'LightCraft', filmcraft: 'FilmCraft', effectcraft: 'EffectCraft' };
  function isServerHost() { return H.kind === 'blender' || H.kind === 'craft'; }
  /** Craft, editing an image file (chimerafx-craft edit; LightCraft's Edit in Other Editor…). */
  function isFileHost() { return H.kind === 'craft' && query('app') === 'file'; }
  /** The app a server host stands for, for messages: Blender, the Craft app's name, or the file. */
  function srvName() {
    if (H.kind !== 'craft') return 'Blender';
    if (isFileHost()) return H.info && H.info.docName ? String(H.info.docName) : 'the file';
    if (H.info && H.info.appName) return String(H.info.appName);
    var a = query('app');
    return (a && CRAFT_APPS[a]) || 'the Craft app';
  }
  H.appName = function () {
    return isServerHost() ? srvName() : H.kind === 'photopea' ? 'Photopea' : H.kind === 'photoshop' ? 'Photoshop' : '';
  };

  function blSession() {
    if (bl.session === null) bl.session = query('session') || '';
    return bl.session;
  }

  function blNotReached() {
    if (H.kind === 'craft') {
      return new Error('The ChimeraFX bridge for ' + srvName() + ' isn’t running any more. Start it again ' +
        '(chimerafx-craft ' + (query('app') || 'photocraft') + '): it opens a new ChimeraFX Studio window.');
    }
    return new Error('Blender is not reachable. Is it still open, with the ChimeraFX add-on enabled? ' +
      'Open ChimeraFX Studio again with Edit Look… on the ChimeraFX node.');
  }

  /**
   * One request to the add-on. opts: { method, json (body), binary (resolve an ArrayBuffer),
   * timeout }. Resolves the JSON answer; an answer that isn't 2xx rejects with the add-on's
   * { error } text when it sent one.
   */
  function blFetch(path, opts) {
    opts = opts || {};
    var F = window.fetch;
    if (typeof F !== 'function') return Promise.reject(new Error('This browser can’t talk to ' + srvName() + ' (it has no fetch).'));
    var headers = {};
    headers[BL_HEADER] = blSession();
    if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
    var Ctrl = window.AbortController, ctrl = typeof Ctrl === 'function' ? new Ctrl() : null;
    var init = { method: opts.method || 'GET', headers: headers, cache: 'no-store' };
    if (opts.json !== undefined) init.body = JSON.stringify(opts.json);
    if (ctrl) init.signal = ctrl.signal;
    var route = path.split('?')[0];
    bl.requests += 1;
    // The timeout settles the request itself: a fetch that ignores the abort must not leave
    // the Studio waiting.
    return new Promise(function (resolve, reject) {
      var settled = false;
      function settle(fn, v) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        bl.requests -= 1;
        fn(v);
      }
      var timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } }
        settle(reject, new Error(srvName() + ' did not answer in time (' + route + ').'));
      }, opts.timeout || BL_TIMING.request);
      var p;
      try { p = Promise.resolve(F.call(window, path, init)); } catch (e) { p = Promise.reject(e); }
      p.then(function (res) {
        if (!res.ok) {
          return res.text().then(function (text) {
            var msg = '';
            try { var j = JSON.parse(text); msg = j && j.error ? String(j.error) : ''; } catch (e) { msg = ''; }
            throw new Error(msg || (srvName() + ' answered ' + res.status + ' to ' + route + '.'));
          });
        }
        return opts.binary ? res.arrayBuffer() : res.json();
      }).then(function (v) { settle(resolve, v); }, function (err) {
        // fetch rejects with a TypeError when nothing listens on the port any more.
        settle(reject, err && err.name === 'TypeError' ? blNotReached() : err);
      });
    });
  }

  /** The frame Blender rendered for the node: meta { width, height, url } -> { width, height, data, full: false }. */
  function blImage(meta) {
    if (!meta || !(meta.width > 0) || !(meta.height > 0) || !meta.url) return Promise.resolve(null);
    emitStatus({ text: H.kind === 'craft' ? 'Receiving the image from ' + srvName() + '…' : 'Receiving the render from Blender…', busy: true, phase: 'init' });
    return blFetch(String(meta.url), { binary: true, timeout: BL_TIMING.request * 4 }).then(function (buf) {
      var bytes = new Uint8Array(buf), need = meta.width * meta.height * 4;
      if (bytes.length !== need) {
        throw new Error(srvName() + ' sent ' + bytes.length + ' bytes for a ' + meta.width + ' × ' + meta.height + ' image (' + need + ' expected).');
      }
      return { width: meta.width, height: meta.height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.length), full: false };
    });
  }

  /** An /api/init (or /api/render) answer -> what init resolves: { info, look, settings, image }. */
  function blLoad(res) {
    res = res || {};
    var info = res.info && typeof res.info === 'object' ? res.info : {};
    info.host = H.kind;
    H.info = info;
    H.settings = res.settings && typeof res.settings === 'object' ? res.settings : {};
    return blImage(res.image).then(function (img) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      return { info: H.info, look: res.look && typeof res.look === 'object' ? res.look : null, settings: H.settings, image: img };
    });
  }

  function blInit() {
    if (!blSession()) {
      return Promise.reject(new Error(H.kind === 'craft'
        ? 'This window isn’t connected to ' + srvName() + '. Start ChimeraFX for ' + srvName() + ' (chimerafx-craft ' + (query('app') || 'photocraft') + '): it opens ChimeraFX Studio on the active layer.'
        : 'This window isn’t connected to Blender. Open ChimeraFX Studio with Edit Look… on the ChimeraFX node in Blender’s compositor.'));
    }
    emitStatus({ text: 'Connecting to ' + srvName() + '…', busy: true, phase: 'init' });
    return blFetch('/api/init').then(blLoad).catch(function (err) {
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  /**
   * Sends the look to the node. Blender stores it in the node (it is saved with the .blend),
   * renders it on the node's last frame with cfx-render and answers with what it did; that
   * message ends the Apply (status, phase 'host').
   */
  function blApply(look, options) {
    if (bl.applying) return Promise.reject(new Error('An Apply is already running.'));
    look = JSON.parse(JSON.stringify(look || {}));
    var name = look.name || 'Look';
    bl.applying = true;
    emitStatus({
      text: isFileHost() ? 'Rendering “' + name + '” at full size and writing it into ' + srvName() + '…'
        : H.kind === 'craft' ? 'Rendering “' + name + '” at full size and adding it to ' + srvName() + '…' : 'Rendering “' + name + '” in Blender…',
      busy: true, progress: 0.4, phase: 'host'
    });
    return blFetch('/api/apply', { method: 'POST', json: { look: look, options: options || {} }, timeout: BL_TIMING.apply }).then(function (r) {
      bl.applying = false;
      emitStatus({ text: (r && r.message) ? String(r.message) : 'Applied “' + name + '” in ' + srvName() + '.', busy: false, phase: 'host' });
      return true;
    }, function (err) {
      bl.applying = false;
      throw err;
    });
  }

  /** Re-render: Blender renders the preview again (preview samples and size), then it is read like at init. */
  function blReload() {
    if (bl.rendering) return Promise.reject(new Error(H.kind === 'craft' ? 'ChimeraFX is already reading the image from ' + srvName() + '.' : 'Blender is already rendering the preview.'));
    if (bl.applying) return Promise.reject(new Error('Wait until the Apply has finished.'));
    bl.rendering = true;
    emitStatus({ text: H.kind === 'craft' ? 'Reading the image from ' + srvName() + '…' : 'Rendering the preview in Blender…', busy: true, phase: 'init' });
    return blFetch('/api/render', { method: 'POST', json: {}, timeout: BL_TIMING.render }).then(blLoad).then(function (r) {
      bl.rendering = false;
      return { info: r.info, image: r.image, look: r.look };
    }, function (err) {
      bl.rendering = false;
      emitStatus({ text: '', busy: false, phase: 'init' });
      throw err;
    });
  }

  H.blender = {
    HEADER: BL_HEADER,
    timing: BL_TIMING,
    /** For tests and debugging: what the bridge is doing. */
    state: function () {
      return { session: blSession(), applying: bl.applying, rendering: bl.rendering, requests: bl.requests };
    }
  };
  /** Craft apps talk through the same server code (the ChimeraFX bridge). */
  H.craft = {
    HEADER: BL_HEADER, timing: BL_TIMING, state: H.blender.state,
    app: function () { return query('app') || ''; },
    /** True when the Studio edits an image file rather than an app's layer. */
    isFile: isFileHost
  };
  // The bridge quits a little after its Studio window closes (craft/bridge.mjs): the window pings
  // it every minute while open, and says goodbye when it closes (/api/bye; a beacon can't carry
  // the session header, so that one route takes the token in the query). Not every browser
  // delivers the goodbye, so the pings decide in the end.
  var PING_MS = 60000;
  function craftPing() {
    if (H.kind !== 'craft' || !blSession() || typeof window.fetch !== 'function') return;
    var headers = {};
    headers[BL_HEADER] = blSession();
    try { Promise.resolve(window.fetch('/api/ping', { headers: headers, cache: 'no-store' })).catch(function () {}); } catch (e) { /* the bridge is gone */ }
    window.setTimeout(craftPing, PING_MS);
  }
  if (H.kind === 'craft' && typeof window.setTimeout === 'function') window.setTimeout(craftPing, PING_MS);
  if (H.kind === 'craft' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', function () {
      try {
        if (navigator && typeof navigator.sendBeacon === 'function' && blSession()) navigator.sendBeacon('/api/bye?session=' + encodeURIComponent(blSession()));
      } catch (e) { /* the window is closing anyway */ }
    });
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  var initPromise = null;
  var readyResolve = null;
  var readyPromise = new Promise(function (r) { readyResolve = r; });

  H.init = function () {
    if (initPromise) return initPromise;
    H.kind = detectKind(true);
    if (H.kind === 'photoshop') {
      var framed = false;
      try { framed = window.parent && window.parent !== window; } catch (e) { framed = true; }
      if (!hasUxpHost() && (query('mock') === '1' || !framed)) installMock();
      initPromise = photoshopInit();
    } else if (H.kind === 'photopea') {
      // Storage is the iframe's own localStorage, as in the browser; the image comes from Photopea.
      ppListen();
      try { ppWatchVisible(); } catch (e) { if (window.console) console.warn('[ChimeraFX] could not watch the visible part of the panel:', e && e.message); }
      initPromise = Promise.all([H.storage.get(H.KEYS.settings), H.storage.get(H.KEYS.session)]).then(function (r) {
        var session = r[1];
        H.settings = r[0] || {};
        return ppLoad().then(function (res) {
          return { info: res.info, look: session && session.look ? session.look : null, settings: H.settings, image: res.image };
        });
      });
    } else if (H.kind === 'blender' || H.kind === 'craft') {
      // Blender: the look is the node's own (null for a new node). Craft: the bridge sends the
      // look to start from (the last session's, kept in its storage).
      initPromise = blInit();
    } else {
      initPromise = Promise.all([H.storage.get(H.KEYS.settings), H.storage.get(H.KEYS.session)]).then(function (r) {
        var session = r[1];
        H.info = { host: 'browser' };
        H.settings = r[0] || {};
        return { info: H.info, look: session && session.look ? session.look : null, settings: H.settings, image: null };
      });
    }
    initPromise.then(function () { readyResolve(); }, function () { readyResolve(); });
    return initPromise;
  };

  /** Resolves once the host handshake settled (immediately in browser mode). */
  function whenReady() { return H.kind === 'photoshop' ? readyPromise : Promise.resolve(); }
  H.ready = whenReady;

  H.storage = {
    /** The value of `key`, or null when nothing (or nothing readable) is stored. */
    get: function (key) {
      if (isServerHost()) {
        // Blender (or the Craft bridge) keeps it in a folder of its own: no local fallback, for the reason below.
        return blFetch('/api/storage?key=' + encodeURIComponent(key)).then(function (r) {
          return r && r.value !== undefined ? r.value : null;
        }, function (err) {
          if (window.console) console.warn('[ChimeraFX] storage.get via ' + srvName() + ' failed:', err && err.message);
          throw err;
        });
      }
      if (H.kind !== 'photoshop') return Promise.resolve(lsGet(key));
      // No local fallback here: the plugin's page has no localStorage, so a fallback would
      // read "nothing saved" and the next save would overwrite what Photoshop has stored.
      return whenReady().then(function () { return request('storage.get', { key: key }, 10000); }).catch(function (err) {
        if (window.console) console.warn('[ChimeraFX] storage.get via Photoshop failed:', err && err.message);
        throw err;
      });
    },
    /**
     * A detailed read for data that must never be overwritten by mistake (My Looks):
     * Promise<{ state: 'ok' | 'absent' | 'blocked' | 'unreadable', value, raw }>. Browser and
     * Photopea: localStorage, as lsRead reports it. Photoshop and Blender: the host's store
     * ('ok' or 'absent', raw null); a failed request rejects, as get does.
     */
    read: function (key) {
      if (H.kind !== 'photoshop' && !isServerHost()) return Promise.resolve(lsRead(key));
      return H.storage.get(key).then(function (v) {
        return v === null || v === undefined ? { state: 'absent', value: null, raw: null } : { state: 'ok', value: v, raw: null };
      });
    },
    /**
     * Stores `value`. Resolves true when it was stored, false when the browser refuses storage
     * here and it is only kept in memory until the page closes; rejects when storage is full
     * (the error has quota: true) or Photoshop could not store it.
     */
    set: function (key, value) {
      if (isServerHost()) {
        return blFetch('/api/storage?key=' + encodeURIComponent(key), { method: 'PUT', json: { value: value === undefined ? null : value } })
          .then(function () { return true; }, function (err) {
            throw new Error(srvName() + ' could not store it (' + ((err && err.message) || 'no answer') + ').');
          });
      }
      if (H.kind !== 'photoshop') {
        try { return Promise.resolve(lsSet(key, value)); } catch (e) { return Promise.reject(e); }
      }
      // The plugin answers true; the built-in mock answers false when its value only reached memory.
      return whenReady().then(function () { return request('storage.set', { key: key, value: value }, 10000); }).then(function (r) { return r !== false; }, function (err) {
        if (window.console) console.warn('[ChimeraFX] storage.set via Photoshop failed, using local storage:', err && err.message);
        // The plugin's WebView is a file: page without localStorage: if that fallback only
        // reached memory, say so instead of pretending the data was saved.
        if (lsSet(key, value)) return true;
        throw new Error('Photoshop could not store it (' + ((err && err.message) || 'no answer') + ').');
      });
    }
  };

  /** openFile({ accept: ['.cube'], binary }) -> Promise<{ name, text } | { name, bytes } | null> */
  H.openFile = function (opts) {
    opts = opts || {};
    if (H.kind !== 'photoshop') return browserOpenFile(opts);
    return request('file.open', { accept: [].concat(opts.accept || []), binary: !!opts.binary }, 15 * 60 * 1000).then(function (r) {
      if (!r) return null;
      var out = { name: r.name || 'file' };
      if (opts.binary) {
        if (typeof r.base64 === 'string') out.bytes = b64ToBytes(r.base64);
        else if (r.bytes && r.bytes.length !== undefined) out.bytes = Uint8Array.from(r.bytes);
        else if (typeof r.text === 'string' && window.TextEncoder) out.bytes = new TextEncoder().encode(r.text);
        else out.bytes = new Uint8Array(0);
      } else {
        if (typeof r.text === 'string') out.text = r.text;
        else if (typeof r.base64 === 'string') out.text = window.TextDecoder ? new TextDecoder().decode(b64ToBytes(r.base64)) : '';
        else out.text = '';
      }
      return out;
    });
  };

  /** saveFile({ name, text | bytes | blob, mime }) -> Promise<boolean> */
  H.saveFile = function (opts) {
    opts = opts || {};
    if (H.kind !== 'photoshop') return browserSaveFile(opts);
    var prep = opts.blob ? blobToBytes(opts.blob).then(function (b) { return { bytes: b }; }) : Promise.resolve(opts);
    return prep.then(function (src) {
      var params = { name: opts.name || 'untitled', mime: opts.mime || 'application/octet-stream' };
      if (src.text !== undefined && src.text !== null && !src.bytes) params.text = String(src.text);
      else params.base64 = bytesToB64(src.bytes || new Uint8Array(0));
      return request('file.save', params, 15 * 60 * 1000);
    }).then(function (r) { return !!(r && r.saved); });
  };

  /**
   * Photoshop: "Passes as separate layers" — Apply makes one layer per pass (its opacity and
   * blend mode), clipped to the layer like one look layer, with the strength as the original on
   * a layer above them and a Top layer on top, instead of one layer. Starts from the plugin's settings at init (for a re-edit: how that
   * look was applied); setPassLayers changes it for this window (the plugin remembers what a
   * new look is applied with). Always false in the other hosts and in 32-bit documents.
   */
  H.passLayers = function () {
    return H.kind === 'photoshop' && !!(H.settings && H.settings.passLayers) && !H.passLayersBlocked();
  };
  H.setPassLayers = function (on) {
    if (H.kind !== 'photoshop') return false;
    if (!H.settings || typeof H.settings !== 'object') H.settings = {};
    H.settings.passLayers = !!on;
    return H.passLayers();
  };
  /** Why passes can't be separate layers in this document ('' when they can). */
  H.passLayersBlocked = function () {
    if (H.kind !== 'photoshop' || !H.info || Number(H.info.bitDepth) !== 32) return '';
    return 'Passes can’t be separate layers in a 32-bit document: Photoshop blends 32-bit layers in linear light, so Apply makes one layer.';
  };

  /**
   * Photoshop: the plugin closes the window, then renders the look on the layer.
   * Photopea: renders here and adds the layer; progress and the result come as status
   * messages (phase 'host'); resolves true when the layer is in the document.
   * Blender: sends the look to the ChimeraFX node, which stores it and renders it on its last
   * frame (cfx-render); Blender's answer ends the Apply as a status message.
   */
  H.apply = function (look, options) {
    if (H.kind === 'photopea') return ppApply(look, options);
    if (isServerHost()) return blApply(look, options);
    if (H.kind !== 'photoshop') return Promise.resolve(false);
    try {
      post({ type: 'cfx:apply', look: look, options: options || { strengthMode: 'opacity' } });
      return Promise.resolve(true);
    } catch (e) {
      return Promise.reject(e);
    }
  };

  /**
   * Photoshop: close without changes. Photopea: a plugin can't close its panel; this stops a
   * running Apply until its layer has been sent (resolves true when it did), else does nothing.
   */
  H.cancel = function () {
    if (H.kind === 'photopea') {
      var job = pp.job;
      if (!job || job.sent || job.cancelled) return Promise.resolve(false);
      job.cancelled = true;
      if (job.task) job.task.cancel();
      return Promise.resolve(true);
    }
    if (H.kind !== 'photoshop') return Promise.resolve(false);
    try { post({ type: 'cfx:cancel' }); return Promise.resolve(true); } catch (e) { return Promise.reject(e); }
  };

  /**
   * Photopea: reads the image again (the panel stays open while the user switches documents
   * or layers). Resolves { info, image } like init (image null when no document is open).
   * Blender: renders the node's preview again (preview samples and size), then reads it.
   */
  H.reload = function () {
    if (isServerHost()) return blReload();
    if (H.kind !== 'photopea') return Promise.reject(new Error('Reload works in Photopea, Blender and the Craft apps only.'));
    if (pp.job) return Promise.reject(new Error('Wait until the Apply has finished.'));
    ppListen();
    return ppLoad();
  };

  // Start listening right away in Photoshop mode so no early message is lost.
  if (H.kind === 'photoshop') listen();
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/20-state.js ---- */
/*
 * ChimeraFX Studio — application state (UI.state).
 *
 * Holds the current look (ChimeraFX.look model, format v2: passes bottom -> top plus one
 * global Top group), the ACTIVE PASS (the pass the chain strip shows, where new tools go),
 * the selected tool (always in the active pass or in Top), view settings and an undo/redo
 * history of look snapshots. Every change goes through a command here, which records
 * history and emits an event:
 *
 *   'look'        { kind: 'params'|'toggle'|'structure'|'replace'|'strength'|'meta'|'pass', toolId, passId, key, keys, final, source, op }
 *                 kind 'structure' ops: 'add' 'remove' 'move' 'duplicate' (tools; passId = the
 *                 tool's pass, null in Top) and 'addPass' 'addLook' (+ passIds) 'removePass'
 *                 'movePass' (+ from, to) 'duplicatePass' (+ sourceId) (passes)
 *                 kind 'pass': a pass setting changed; keys from 'name' 'enabled' 'opacity'
 *                 'blend' 'source' (non-final while an opacity drag is in progress)
 *   'pass'        { id }                           the active pass changed (after the 'look' event)
 *   'select'      { id }
 *   'history'     { canUndo, canRedo, undoLabel, redoLabel }
 *   'view'        { mode, hold }                 Before / Split / After (+ "\" hold)
 *   'zoomRequest' 'fit' | 1 | 'in' | 'out' | number   (handled by the viewer)
 *   'zoom'        { zoom, fit, percent }           (reported by the viewer)
 *   'image'       { width, height, name, ... }     (emitted by the renderer)
 *   'frame'       rendered preview frame          (emitted by the renderer)
 *   'drag'        HTML5 drag payload or null      (library/chain drag & drop)
 *   'showControls' / 'showTools'                 right panel tab requests
 *
 * Continuous edits (slider drags, pass opacity drags) are coalesced into one undo step:
 * the first non-final edit snapshots the look, further edits of the same param merge
 * until a short pause after the final one. A step whose edits leave the look as it was
 * (a gesture that ends where it began, a toggle undone within the merge window, an edit
 * that sets what is already there) is dropped again. Snapshots also keep the selection and
 * the active pass, so undo/redo return to the pass that was being edited.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom;
  var S = UI.state = {
    look: null,
    selectedId: null,
    activePassId: null,
    viewMode: 'after',
    holdBefore: false,
    zoomInfo: { zoom: 1, fit: true, percent: 100 },
    image: null,
    info: null,
    settings: {},
    drag: null
  };

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  var listeners = Object.create(null);
  S.on = function (ev, fn) {
    (listeners[ev] = listeners[ev] || []).push(fn);
    return function () { S.off(ev, fn); };
  };
  S.off = function (ev, fn) {
    var l = listeners[ev];
    if (!l) return;
    var i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  };
  S.emit = function (ev, data) {
    var l = listeners[ev];
    if (!l) return;
    l.slice().forEach(function (fn) {
      try { fn(data); } catch (e) { if (window.console) console.error('[ChimeraFX] "' + ev + '" listener failed:', e); }
    });
  };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  /** Structural deep clone of plain data; strings and typed arrays are shared (immutable by convention). */
  function clone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return v;
    var i;
    if (Array.isArray(v)) {
      var a = new Array(v.length);
      for (i = 0; i < v.length; i++) a[i] = clone(v[i]);
      return a;
    }
    var o = {};
    for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = clone(v[k]);
    return o;
  }
  S.clone = clone;

  /** A tool of the look by id: in any pass or in the Top group. */
  S.getTool = function (id) { return id && S.look ? LS.look.findTool(S.look, id) : null; };
  S.selectedTool = function () { return S.getTool(S.selectedId); };
  /** A pass of the look by id (null if unknown). */
  S.getPass = function (id) { return id && S.look ? LS.look.findPass(S.look, id) : null; };
  /** The active pass: the one the chain strip shows and new tools go to (falls back to the bottom pass). */
  S.pass = function () {
    if (!S.look) return null;
    return S.getPass(S.activePassId) || LS.look.passesOf(S.look)[0] || null;
  };
  /** The pass that holds tool `id` (null for a tool in the Top group or an unknown id). */
  S.passOfTool = function (id) { return id && S.look ? LS.look.passOfTool(S.look, id) : null; };
  S.def = function (toolOrType) {
    if (!toolOrType) return null;
    return LS.getTool(typeof toolOrType === 'string' ? toolOrType : toolOrType.type);
  };
  S.toolName = function (tool) { var d = S.def(tool); return d ? d.name : (tool && tool.type) || 'Tool'; };
  S.stageLabel = function (id) {
    var st = (LS.STAGES || []).filter(function (s) { return s.id === id; })[0];
    return st ? st.label : id;
  };
  /**
   * Tools of one stage, in chain order: the Top group's tools for 'top', otherwise that stage
   * of pass `passId` (default: the active pass).
   */
  S.stageTools = function (stage, passId) {
    if (!S.look) return [];
    if (stage === 'top') return LS.look.topTools(S.look);
    var pass = passId ? S.getPass(passId) : S.pass();
    return LS.look.passTools(pass).filter(function (t) { return t.stage === stage; });
  };
  /** Position of a tool among the tools of its stage, in its own pass (or the Top group). */
  S.indexInStage = function (tool) {
    if (!tool || !S.look) return -1;
    var p = tool.stage === 'top' ? null : S.passOfTool(tool.id);
    return S.stageTools(tool.stage, p ? p.id : null).indexOf(tool);
  };

  function findSpec(def, key) {
    for (var i = 0; i < def.params.length; i++) if (def.params[i].key === key) return def.params[i];
    return null;
  }
  S.findSpec = findSpec;

  /** Evaluates a param's showIf condition ({ key, equals | notEquals | in }) against params. */
  S.paramVisible = function (spec, params) {
    var c = spec && spec.showIf;
    if (!c || !c.key) return true;
    var v = params ? params[c.key] : undefined;
    if (Object.prototype.hasOwnProperty.call(c, 'equals')) return v === c.equals;
    if (Object.prototype.hasOwnProperty.call(c, 'notEquals')) return v !== c.notEquals;
    if (Array.isArray(c.in)) return c.in.indexOf(v) >= 0;
    return true;
  };

  /** Normalizes a single param value through the engine's schema rules. */
  function normalizeOne(spec, value) {
    var tmp = {};
    tmp[spec.key] = value;
    return LS.params.normalize({ params: [spec] }, tmp)[spec.key];
  }

  function cleanLook(input) {
    var res = LS.look.normalize(input);
    var src = typeof input === 'string' ? null : input;
    if (src && src.userLookId) res.look.userLookId = src.userLookId;
    return res;
  }
  S.cleanLook = cleanLook;

  // ---------------------------------------------------------------------------
  // Active pass bookkeeping
  // ---------------------------------------------------------------------------
  function validPassId(id) { return S.getPass(id) ? id : null; }
  function firstPassId() { var p = LS.look.passesOf(S.look)[0]; return p ? p.id : null; }
  function passIdOfTool(id) { var p = S.passOfTool(id); return p ? p.id : null; }
  /** True if tool `id` exists and sits in the active pass or in the Top group. */
  function inActive(id) {
    if (!S.getTool(id)) return false;
    var p = S.passOfTool(id);
    return !p || p.id === S.activePassId;
  }
  /**
   * Emits a look event after a command, with `passId` made active first (default: keep the
   * active pass if it still exists, else the bottom pass). A selected tool that is no longer
   * in the active pass (or in Top) is deselected. 'pass' and 'select' follow the 'look' event
   * when they changed.
   */
  function emitLook(evt, passId) {
    var prevPass = S.activePassId, prevSel = S.selectedId;
    S.activePassId = validPassId(passId) || validPassId(prevPass) || firstPassId();
    if (S.selectedId && !inActive(S.selectedId)) S.selectedId = null;
    S.emit('look', evt);
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    if (S.selectedId !== prevSel) S.emit('select', { id: S.selectedId });
  }
  function passLabel(p) { return '“' + ((p && p.name) || 'Pass') + '”'; }

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------
  var MAX_STEPS = 150, MERGE_MS = 700;
  // made: what the last new step took ({ entry, redo, shifted }), so a step that turns out to
  // change nothing can be dropped with the undo and redo stacks left exactly as before it.
  var hist = { undo: [], redo: [], key: null, time: 0, open: false, made: null };

  function emitHistory() {
    S.emit('history', S.historyInfo());
  }
  S.historyInfo = function () {
    return {
      canUndo: hist.undo.length > 0,
      canRedo: hist.redo.length > 0,
      undoLabel: hist.undo.length ? hist.undo[hist.undo.length - 1].label : '',
      redoLabel: hist.redo.length ? hist.redo[hist.redo.length - 1].label : ''
    };
  };
  S.canUndo = function () { return hist.undo.length > 0; };
  S.canRedo = function () { return hist.redo.length > 0; };

  /**
   * Records the state BEFORE a change. Same-key edits merge while open or within MERGE_MS.
   * Returns true for a new step (false: merged). `quiet`: the caller emits 'history' itself
   * once the edit is applied (settle).
   */
  function checkpoint(label, key, quiet) {
    var now = Date.now();
    if (key && key === hist.key && hist.undo.length && (hist.open || now - hist.time < MERGE_MS)) {
      hist.time = now;
      return false;
    }
    var entry = snapshot(label || 'Edit');
    hist.undo.push(entry);
    hist.made = { entry: entry, redo: hist.redo, shifted: hist.undo.length > MAX_STEPS ? hist.undo.shift() : null };
    hist.redo = [];
    hist.key = key || null;
    hist.time = now;
    hist.open = false;
    if (!quiet) emitHistory();
    return true;
  }
  function breakMerge() { hist.key = null; hist.open = false; }

  /** Deep equality of plain look data; shared strings and typed arrays compare by reference first. */
  function same(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return false;
    var i;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    var ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (i = 0; i < ka.length; i++) if (!Object.prototype.hasOwnProperty.call(b, ka[i]) || !same(a[ka[i]], b[ka[i]])) return false;
    return true;
  }

  /**
   * Ends a keyed edit (setParam / setParams / setStrength / setPass) once it is applied; `fresh`:
   * its checkpoint made a new step. If the look is back to the snapshot of the step it made or
   * merged into, that step changes nothing (an eyedropper drag cancelled half-way, a source
   * toggled twice within MERGE_MS, a LUT session that ends on its first LUT, an edit that sets
   * what is there): it is dropped, the redo steps and the oldest step its checkpoint took come
   * back, merging stops (the next edit starts a fresh step). 'history' is emitted when the
   * stacks changed.
   */
  function settle(fresh) {
    var made = hist.made, top = hist.undo[hist.undo.length - 1];
    if (made && top === made.entry && same(top.look, S.look)) {
      hist.undo.pop();
      if (made.shifted) hist.undo.unshift(made.shifted);
      hist.redo = made.redo;
      hist.made = null;
      breakMerge();
      if (!fresh) emitHistory(); // the step was announced when it was made
      return;
    }
    if (fresh) emitHistory();
  }

  function restore(entry, how) {
    breakMerge();
    hist.made = null;
    var prevPass = S.activePassId;
    S.look = entry.look;
    var sel = entry.sel && S.getTool(entry.sel) ? entry.sel : (S.getTool(S.selectedId) ? S.selectedId : null);
    // Back to the pass that was being edited (then the selected tool's pass, the current one, the bottom one).
    S.activePassId = validPassId(entry.pass) || passIdOfTool(sel) || validPassId(prevPass) || firstPassId();
    if (sel && !inActive(sel)) sel = null;
    S.selectedId = sel;
    S.emit('look', { kind: 'replace', source: 'history', how: how, label: entry.label });
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    S.emit('select', { id: sel });
    emitHistory();
  }

  function snapshot(label) { return { look: clone(S.look), sel: S.selectedId, pass: S.activePassId, label: label }; }

  S.undo = function () {
    if (!hist.undo.length) return false;
    var e = hist.undo.pop();
    hist.redo.push(snapshot(e.label));
    restore(e, 'undo');
    return true;
  };
  S.redo = function () {
    if (!hist.redo.length) return false;
    var e = hist.redo.pop();
    hist.undo.push(snapshot(e.label));
    restore(e, 'redo');
    return true;
  };
  S.clearHistory = function () {
    hist.undo.length = 0; hist.redo.length = 0; hist.made = null; breakMerge();
    emitHistory();
  };

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------
  S.init = function (look) {
    S.look = look ? cleanLook(look).look : LS.look.create('Untitled Look');
    S.selectedId = null;
    S.activePassId = firstPassId();
    S.clearHistory();
  };

  /** The topmost pass that holds a tool, else the topmost pass: where a loaded look opens. */
  function topPassWithTools() {
    var ps = LS.look.passesOf(S.look);
    for (var i = ps.length - 1; i >= 0; i--) if (ps[i] && ps[i].tools && ps[i].tools.length) return ps[i].id;
    return ps.length ? ps[ps.length - 1].id : null;
  }

  /**
   * Replaces the whole look (loading a saved look, import, new, a restored session, Photoshop's
   * Re-edit / "Load last applied look"). Returns normalization warnings.
   * opts: { record (default true: one undo step), label, source, select (tool id), passId }.
   * The active pass becomes opts.passId, else the selected tool's pass, else the topmost pass
   * that holds a tool (so a stack never opens on an empty 'Base'), else the topmost pass.
   * (Undo / redo keep their own rule: back to the pass that was being edited.)
   */
  S.setLook = function (look, opts) {
    opts = opts || {};
    var res = cleanLook(look);
    if (opts.record !== false) checkpoint(opts.label || 'Load look', null);
    breakMerge();
    var prevPass = S.activePassId;
    S.look = res.look;
    S.selectedId = opts.select && S.getTool(opts.select) ? opts.select : null;
    S.activePassId = validPassId(opts.passId) || passIdOfTool(S.selectedId) || topPassWithTools();
    if (S.selectedId && !inActive(S.selectedId)) S.selectedId = null;
    S.emit('look', { kind: 'replace', source: opts.source || 'load' });
    if (S.activePassId !== prevPass) S.emit('pass', { id: S.activePassId });
    S.emit('select', { id: S.selectedId });
    return res.warnings;
  };

  /** Selects a tool (null: none). A tool in another pass makes that pass active first ('pass', then 'select'). */
  S.select = function (id) {
    if (id && !S.getTool(id)) id = null;
    var pass = id ? S.passOfTool(id) : null;
    var switchPass = !!pass && pass.id !== S.activePassId;
    if (id === S.selectedId && !switchPass) return;
    S.selectedId = id || null;
    if (switchPass) {
      S.activePassId = pass.id;
      S.emit('pass', { id: pass.id });
    }
    S.emit('select', { id: S.selectedId });
  };

  /**
   * Adds a tool (index = position within the stage, default end) and selects it. Stage 'top'
   * puts it in the look's Top group, any other stage in pass `passId` (default: the active
   * pass; the stacked chain drops into any pass's row); a stage the tool can't take falls back
   * to its default stage. Selecting it makes its pass active.
   */
  S.addTool = function (type, stage, index, params, passId) {
    var def = LS.getTool(type);
    if (!def || !S.look) return null;
    checkpoint('Add ' + def.name, null);
    var st = stage && LS.stageAllows(def, stage) ? stage : def.defaultStage;
    var pass = st === 'top' ? null : (S.getPass(passId) || S.pass());
    var tool = LS.look.addTool(S.look, type, st, params, index === null ? undefined : index, pass ? { passId: pass.id } : null);
    S.emit('look', { kind: 'structure', op: 'add', toolId: tool.id, passId: pass ? pass.id : null });
    S.select(tool.id);
    return tool;
  };

  S.removeTool = function (id) {
    var tool = S.getTool(id);
    if (!tool) return false;
    var pass = S.passOfTool(id);
    var same = S.stageTools(tool.stage, pass ? pass.id : null);
    var i = same.indexOf(tool);
    var neighbour = same[i + 1] || same[i - 1] || null;
    checkpoint('Remove ' + S.toolName(tool), null);
    LS.look.removeTool(S.look, id);
    S.emit('look', { kind: 'structure', op: 'remove', toolId: id, passId: pass ? pass.id : null });
    if (S.selectedId === id) S.select(neighbour ? neighbour.id : null);
    return true;
  };

  /**
   * Moves a tool to `stage` at `index` (position among the stage's other tools). Into 'top' it
   * moves to the Top group. To a home stage it goes to pass `passId` when given (the stacked
   * chain's rows: another pass), else it stays in its own pass (out of Top: the active pass).
   * Returns false if the tool can't go there or nothing would change.
   */
  S.moveTool = function (id, stage, index, passId) {
    var tool = S.getTool(id);
    if (!tool) return false;
    var def = S.def(tool);
    if (!def || !LS.stageAllows(def, stage)) return false;
    var from = S.passOfTool(id); // null: the tool is in Top
    var to = stage === 'top' ? null : (S.getPass(passId) || from || S.pass());
    var others = S.stageTools(stage, to ? to.id : null).filter(function (t) { return t !== tool; });
    var target = index === undefined || index === null ? others.length : D.clamp(index | 0, 0, others.length);
    if (tool.stage === stage && from === to && S.indexInStage(tool) === target) return false;
    checkpoint((tool.stage === stage && from === to ? 'Reorder ' : 'Move ') + def.name, null);
    LS.look.moveTool(S.look, id, stage, target, to ? { passId: to.id } : null);
    S.emit('look', { kind: 'structure', op: 'move', toolId: id, passId: to ? to.id : null });
    return true;
  };

  /** Duplicates a tool right after itself, in its own pass (or Top), and selects the copy. */
  S.duplicateTool = function (id) {
    var tool = S.getTool(id);
    if (!tool) return null;
    checkpoint('Duplicate ' + S.toolName(tool), null);
    var copy = LS.look.duplicateTool(S.look, id);
    if (!copy) return null;
    S.emit('look', { kind: 'structure', op: 'duplicate', toolId: copy.id, passId: passIdOfTool(copy.id) });
    S.select(copy.id);
    return copy;
  };

  /**
   * Option/Alt-drag of a chip: a copy of tool `id` goes to `stage`, at `index` among the tools
   * already there (the original included, since it stays; default: the end), in pass `passId`
   * (default: the tool's own pass; 'top' needs none). One undo step; selects the copy. Returns
   * it, or null when `stage` doesn't take the tool.
   */
  S.duplicateToolTo = function (id, stage, index, passId) {
    var tool = S.getTool(id);
    if (!tool) return null;
    var def = S.def(tool);
    if (!def || !LS.stageAllows(def, stage)) return null;
    var to = stage === 'top' ? null : (S.getPass(passId) || S.passOfTool(id) || S.pass());
    var there = S.stageTools(stage, to ? to.id : null);
    var target = index === undefined || index === null ? there.length : D.clamp(index | 0, 0, there.length);
    checkpoint('Duplicate ' + S.toolName(tool), null);
    var copy = LS.look.duplicateTool(S.look, id); // right after the original, for now
    if (!copy) return null;
    // Among the tools at the target, the copy excluded: the ones that were there before.
    LS.look.moveTool(S.look, copy.id, stage, target, to ? { passId: to.id } : null);
    S.emit('look', { kind: 'structure', op: 'duplicate', toolId: copy.id, passId: to ? to.id : null });
    S.select(copy.id);
    return copy;
  };

  S.toggleTool = function (id, enabled) {
    var tool = S.getTool(id);
    if (!tool) return;
    var on = enabled === undefined ? tool.enabled === false : !!enabled;
    if ((tool.enabled !== false) === on) return;
    checkpoint((on ? 'Enable ' : 'Disable ') + S.toolName(tool), null);
    tool.enabled = on;
    S.emit('look', { kind: 'toggle', toolId: id, final: true });
  };

  S.resetTool = function (id) {
    var tool = S.getTool(id), def = S.def(tool);
    if (!tool || !def) return;
    checkpoint('Reset ' + def.name, null);
    tool.params = LS.params.defaults(def);
    S.emit('look', { kind: 'params', toolId: id, key: null, final: true, source: 'reset' });
  };

  /** Sets one param. opts: { final, source }. Non-final edits coalesce into one undo step. */
  S.setParam = function (id, key, value, opts) {
    opts = opts || {};
    var tool = S.getTool(id);
    if (!tool) return;
    var def = S.def(tool), spec = def ? findSpec(def, key) : null;
    var mk = 'p:' + id + ':' + key;
    var nv = spec ? normalizeOne(spec, value) : value;
    var evt = { kind: 'params', toolId: id, key: key, final: !!opts.final, source: opts.source || null };
    if (!(hist.key === mk && hist.open) && LS.util.stableStringify(tool.params[key]) === LS.util.stableStringify(nv)) {
      S.emit('look', evt); // nothing changed: no undo step, but listeners still see the final flag
      return;
    }
    var fresh = checkpoint((def ? def.name : tool.type) + (spec ? ': ' + (spec.label || D.humanize(key)) : ''), mk, true);
    hist.open = !opts.final;
    tool.params[key] = nv;
    settle(fresh);
    S.emit('look', evt);
  };

  /** Sets several params of one tool as a single undo step. opts.newStep: never merge into the step before. */
  S.setParams = function (id, values, opts) {
    opts = opts || {};
    var tool = S.getTool(id);
    if (!tool) return;
    var def = S.def(tool);
    var keys = Object.keys(values);
    if (opts.newStep) breakMerge();
    // Named like a one-param step (setParam): the params' labels, as the controls show them.
    var labels = keys.map(function (k) { var spec = def ? findSpec(def, k) : null; return (spec && spec.label) || D.humanize(k); });
    var fresh = checkpoint((def ? def.name : tool.type) + ': ' + labels.join(', '), 'p:' + id + ':' + keys.join(','), true);
    hist.open = !opts.final;
    keys.forEach(function (k) {
      var spec = def ? findSpec(def, k) : null;
      tool.params[k] = spec ? normalizeOne(spec, values[k]) : values[k];
    });
    settle(fresh);
    S.emit('look', { kind: 'params', toolId: id, key: keys.length === 1 ? keys[0] : null, keys: keys, final: !!opts.final, source: opts.source || null });
  };

  S.setStrength = function (v, opts) {
    opts = opts || {};
    v = Number(v);
    v = isFinite(v) ? D.clamp(v, 0, 1) : 1;
    var fresh = checkpoint('Strength', 'strength', true);
    hist.open = !opts.final;
    S.look.strength = v;
    settle(fresh);
    S.emit('look', { kind: 'strength', final: !!opts.final, source: opts.source || null });
  };

  S.renameLook = function (name) {
    name = String(name || '').trim() || 'Untitled Look';
    if (name === S.look.name) return;
    checkpoint('Rename look', null);
    S.look.name = name;
    S.emit('look', { kind: 'meta', source: 'rename' });
  };

  // ---------------------------------------------------------------------------
  // Passes (bottom -> top; every command but selectPass is one undo step)
  // ---------------------------------------------------------------------------
  function passCount() { return LS.look.passesOf(S.look).length; }
  function aboveActive() { return LS.look.passIndex(S.look, S.pass().id) + 1; }

  /**
   * Makes pass `id` active: the chain strip shows its tools and new tools go there. A selected
   * tool in another pass is deselected (Top tools stay selected). No undo step. Emits 'pass'.
   * Returns false for an unknown id.
   */
  S.selectPass = function (id) {
    var p = S.getPass(id);
    if (!p) return false;
    if (p.id === S.activePassId) return true;
    S.activePassId = p.id;
    var deselect = !!S.selectedId && !inActive(S.selectedId);
    if (deselect) S.selectedId = null;
    S.emit('pass', { id: p.id });
    if (deselect) S.emit('select', { id: null });
    return true;
  };

  /**
   * Adds a pass and makes it active. Without arguments it is the '+' button: an empty
   * 'Pass N' at 50% Normal reading the composite of the passes below (source 'previous'),
   * directly above the active pass. props { name, enabled, opacity, blend, source, tools }
   * override those defaults (tools are normalized; Top tools among them are ignored); index
   * is its position (bottom = 0; default: above the active pass). Returns the pass, or null
   * when the look already has LS.look.MAX_PASSES passes.
   */
  S.addPass = function (props, index) {
    if (!S.look || passCount() >= LS.look.MAX_PASSES) return null;
    props = props || {};
    var spec = { name: LS.look.nextPassName(S.look), opacity: 0.5, blend: 'normal', source: 'previous' };
    ['name', 'enabled', 'opacity', 'blend', 'source'].forEach(function (k) { if (props[k] !== undefined) spec[k] = props[k]; });
    if (Array.isArray(props.tools)) spec.tools = LS.look.normalize({ passes: [{ tools: props.tools }] }).look.passes[0].tools;
    checkpoint('Add pass', null);
    var pass = LS.look.addPass(S.look, spec, index === undefined || index === null ? aboveActive() : index);
    emitLook({ kind: 'structure', op: 'addPass', passId: pass.id }, pass.id);
    return pass;
  };

  /**
   * Stacks a saved look (v1 or v2) as new passes (LS.look.passesFromLook): a copy with fresh
   * ids of the passes that change the image, re-weighted so the block adds half of the saved
   * look (its strength included); its Top tools join a single pass, or get a 'Top · <look>'
   * pass of their own above several. index: where (bottom = 0; default: on top of the stack).
   * The top new pass becomes active. All or nothing, one undo step: returns the new passes
   * (bottom -> top), or null with nothing changed when the saved look has nothing to stack or
   * its passes don't all fit under LS.look.MAX_PASSES.
   */
  S.addLookAsPass = function (saved, index) {
    if (!S.look || !saved) return null;
    var passes = LS.look.passesFromLook(saved);
    if (!passes.length || passCount() + passes.length > LS.look.MAX_PASSES) return null;
    var name = typeof saved === 'object' && saved.name ? String(saved.name) : 'look';
    checkpoint('Stack “' + name + '”', null);
    var added = LS.look.addPasses(S.look, passes, index === undefined || index === null ? passCount() : index);
    var top = added[added.length - 1];
    emitLook({ kind: 'structure', op: 'addLook', passId: top.id, passIds: added.map(function (p) { return p.id; }) }, top.id);
    return added;
  };

  /**
   * Deletes a pass (a look keeps at least one). If it was active, the pass below it (or the
   * new bottom pass) becomes active. Returns false if nothing was removed.
   */
  S.removePass = function (id) {
    var i = S.look ? LS.look.passIndex(S.look, id) : -1;
    if (i < 0 || passCount() <= 1) return false;
    var p = S.look.passes[i];
    checkpoint('Delete pass ' + passLabel(p), null);
    LS.look.removePass(S.look, id);
    var next = S.activePassId === id ? S.look.passes[Math.max(0, i - 1)].id : S.activePassId;
    emitLook({ kind: 'structure', op: 'removePass', passId: id }, next);
    return true;
  };

  /** Copies a pass (fresh ids, named '… copy') directly above itself and makes the copy active. Returns it, or null. */
  S.duplicatePass = function (id) {
    var p = S.getPass(id);
    if (!p || passCount() >= LS.look.MAX_PASSES) return null;
    checkpoint('Duplicate pass ' + passLabel(p), null);
    var copy = LS.look.duplicatePass(S.look, id);
    if (!copy) return null;
    emitLook({ kind: 'structure', op: 'duplicatePass', passId: copy.id, sourceId: id }, copy.id);
    return copy;
  };

  /**
   * Option/Alt-drag of a pass: a copy of pass `id` (fresh ids, named '… copy') inserted at
   * `index` among the passes (bottom = 0 … passes.length = on top), made active. One undo step.
   * Returns the copy, or null (no such pass, or the look already has LS.look.MAX_PASSES).
   */
  S.duplicatePassTo = function (id, index) {
    var p = S.getPass(id);
    if (!p || passCount() >= LS.look.MAX_PASSES) return null;
    var n = passCount();
    var to = LS.util.clamp(LS.util.finite(Number(index), n) | 0, 0, n);
    checkpoint('Duplicate pass ' + passLabel(p), null);
    var copy = LS.look.duplicatePass(S.look, id); // directly above the original, for now
    if (!copy) return null;
    if (LS.look.passIndex(S.look, copy.id) !== to) LS.look.movePass(S.look, copy.id, to);
    emitLook({ kind: 'structure', op: 'duplicatePass', passId: copy.id, sourceId: id }, copy.id);
    return copy;
  };

  /** Moves pass `id` so it ends up at `index` (bottom = 0). Returns false if it didn't move. */
  S.movePass = function (id, index) {
    var i = S.look ? LS.look.passIndex(S.look, id) : -1;
    if (i < 0) return false;
    var to = LS.util.clamp(LS.util.finite(Number(index), i) | 0, 0, passCount() - 1);
    if (to === i) return false;
    checkpoint('Move pass ' + passLabel(S.look.passes[i]), null);
    LS.look.movePass(S.look, id, to);
    S.emit('look', { kind: 'structure', op: 'movePass', passId: id, from: i, to: to });
    return true;
  };

  var PASS_KEYS = ['name', 'enabled', 'opacity', 'blend', 'source'];
  var PASS_KEY_LABELS = { name: 'Name', enabled: 'Visibility', opacity: 'Opacity', blend: 'Blend mode', source: 'Source' };

  /**
   * Changes pass settings: patch { name, enabled, opacity (0..1), blend (LS.look.BLENDS),
   * source ('original'|'previous') }, validated by LS.look.setPass (invalid values are ignored).
   * opts: { final, source }. Like setParam, non-final edits (an opacity drag) coalesce into one
   * undo step. Emits 'look' { kind: 'pass', passId, key, keys, final, source } — also when
   * nothing changed, so listeners see the final flag. Returns true if something changed.
   */
  S.setPass = function (id, patch, opts) {
    opts = opts || {};
    var p = S.getPass(id);
    if (!p || !patch || typeof patch !== 'object') return false;
    var keys = PASS_KEYS.filter(function (k) { return patch[k] !== undefined; });
    if (!keys.length) return false;
    // What LS.look.setPass would make of the patch, tried on a copy of the settings.
    var probe = { id: p.id, name: p.name, enabled: p.enabled, opacity: p.opacity, blend: p.blend, source: p.source, tools: [] };
    LS.look.setPass({ passes: [probe] }, id, patch);
    var changed = keys.some(function (k) { return probe[k] !== p[k]; });
    var mk = 'pass:' + id + ':' + keys.join(',');
    var evt = { kind: 'pass', passId: id, key: keys.length === 1 ? keys[0] : null, keys: keys, final: !!opts.final, source: opts.source || null };
    if (!changed && !(hist.key === mk && hist.open)) {
      S.emit('look', evt);
      return false;
    }
    var fresh = checkpoint(keys.length === 1 && keys[0] === 'name' ? 'Rename pass ' + passLabel(p)
      : 'Pass ' + passLabel(p) + ': ' + keys.map(function (k) { return PASS_KEY_LABELS[k]; }).join(', '), mk, true);
    hist.open = !opts.final;
    LS.look.setPass(S.look, id, patch);
    settle(fresh);
    S.emit('look', evt);
    return changed;
  };

  /** Shows / hides a pass (enabled: true, false, or undefined to toggle). Returns true if it changed. */
  S.togglePass = function (id, enabled) {
    var p = S.getPass(id);
    if (!p) return false;
    var on = enabled === undefined ? p.enabled === false : !!enabled;
    if ((p.enabled !== false) === on) return false;
    checkpoint((on ? 'Show pass ' : 'Hide pass ') + passLabel(p), null);
    p.enabled = on;
    S.emit('look', { kind: 'pass', passId: id, key: 'enabled', keys: ['enabled'], final: true, source: null });
    return true;
  };

  // ---------------------------------------------------------------------------
  // View state
  // ---------------------------------------------------------------------------
  S.setViewMode = function (mode) {
    if (mode !== 'before' && mode !== 'split' && mode !== 'after') return;
    if (S.viewMode === mode) return;
    S.viewMode = mode;
    S.emit('view', { mode: mode, hold: S.holdBefore });
  };
  S.setHoldBefore = function (on) {
    on = !!on;
    if (S.holdBefore === on) return;
    S.holdBefore = on;
    S.emit('view', { mode: S.viewMode, hold: on });
  };
  /** Effective mode drawn by the viewer. */
  S.displayMode = function () { return S.holdBefore ? 'before' : S.viewMode; };
  S.requestZoom = function (z) { S.emit('zoomRequest', z); };
  S.setZoomInfo = function (info) { S.zoomInfo = info; S.emit('zoom', info); };

  S.setDrag = function (payload) {
    S.drag = payload || null;
    S.emit('drag', S.drag);
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------
  function onKeyDown(e) {
    if (e.defaultPrevented || D.modalOpen()) return;
    var k = e.key, mod = e.metaKey || e.ctrlKey;
    var typing = D.isTyping(e.target);
    // Native text undo inside text fields; a <select> (a pass's blend mode, a stage) has none.
    var textEntry = typing && !(e.target && e.target.tagName === 'SELECT');
    if (mod && !e.altKey && (k === 'z' || k === 'Z')) {
      if (textEntry) return;
      e.preventDefault();
      if (e.shiftKey) S.redo(); else S.undo();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && (k === 'y' || k === 'Y')) {
      if (textEntry) return;
      e.preventDefault();
      S.redo();
      return;
    }
    if (typing) return;
    if (mod && !e.altKey && !e.shiftKey && (k === 'd' || k === 'D')) {
      e.preventDefault();
      if (S.selectedId) S.duplicateTool(S.selectedId);
      return;
    }
    // Alt+] / Alt+[ (Photoshop's layer keys): the pass above / below becomes active.
    var bracket = e.code === 'BracketRight' || (!e.code && k === ']') ? 1 : (e.code === 'BracketLeft' || (!e.code && k === '[') ? -1 : 0);
    if (e.altKey && !mod && !e.shiftKey && bracket) {
      e.preventDefault();
      var ps = LS.look.passesOf(S.look), next = ps[ps.indexOf(S.pass()) + bracket];
      if (next) S.selectPass(next.id);
      return;
    }
    if (mod || e.altKey) return;
    // Keys aimed at a focused control (slider track, curve editor, color wheel…) stay with it,
    // and the pass panel's Delete / E act on passes (72-passes), never on the selected tool.
    var t = e.target;
    var inWidget = !!(t && t.closest && t.closest('[role="slider"], .gx-w, .menu, .modal, .chain-passes'));
    if (inWidget && (k === 'Delete' || k === 'Backspace' || k === 'e' || k === 'E')) return;
    if (k === 'Delete' || k === 'Backspace') {
      if (!S.selectedId) return;
      e.preventDefault();
      if (!e.repeat) S.removeTool(S.selectedId);
      return;
    }
    if (k === '\\' || e.code === 'Backslash') { e.preventDefault(); S.setHoldBefore(true); return; }
    if (e.repeat) return;
    switch (k) {
      case 'e': case 'E':
        if (S.selectedId) { e.preventDefault(); S.toggleTool(S.selectedId); }
        break;
      case 'i': case 'I': // eyedropper for the selected tool's primary pick target (60-controls starts it)
        if (S.selectedId && LS.pick && LS.pick.targetsOf(S.def(S.selectedTool())).length) { e.preventDefault(); S.emit('pickRequest', { toolId: S.selectedId }); }
        break;
      case 'f': case 'F': e.preventDefault(); S.requestZoom('fit'); break;
      case '1': e.preventDefault(); S.requestZoom(1); break;
      case '+': case '=': e.preventDefault(); S.requestZoom('in'); break;
      case '-': case '_': e.preventDefault(); S.requestZoom('out'); break;
      default: break;
    }
  }
  function onKeyUp(e) {
    if (e.key === '\\' || e.code === 'Backslash') S.setHoldBefore(false);
  }

  var keysInstalled = false;
  S.installKeyboard = function () {
    if (keysInstalled) return;
    keysInstalled = true;
    document.addEventListener('keydown', onKeyDown, false);
    document.addEventListener('keyup', onKeyUp, false);
    window.addEventListener('blur', function () { S.setHoldBefore(false); });
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/30-renderer.js ---- */
/*
 * ChimeraFX Studio — preview rendering (UI.renderer).
 *
 * Proxies built from the source image (all linear-light ChimeraFX.Image):
 *   preview      long edge <= 1400 (1600 on large screens) — what the viewer shows
 *   interactive  half of the preview — rendered while a control is being dragged
 *   thumb        long edge <= 180 — My Looks thumbnails
 * Each proxy has its own ChimeraFX.Session (incremental, cached re-rendering).
 *
 * Renders are coalesced to one per animation frame and run on the main thread
 * (a Worker path is deliberately not used: the engine bundle cannot always be
 * importScripts()-ed from the Photoshop WebView's custom scheme, and the main
 * thread path is fast enough with the interactive proxy).
 *
 * Sessions render the whole look (every pass, then Top) with
 *   session.render(look, { focusPassId: <active pass>, original: <proxy's encoded RGBA8> })
 * (the active pass keeps its intermediate steps cached; the proxy's own RGBA8 is what the
 * in-render strength blend restores from when Top is active). The look strength is applied
 * when encoding: ChimeraFX.image.toRGBA8(result, { original: proxyRGBA,
 * strength: ChimeraFX.look.encodeStrength(look) }), which blends in display space exactly
 * like Photoshop layer opacity — encodeStrength is 1 when the look has active Top tools,
 * because the render then already blended toward the original before Top. So a Strength
 * change only re-encodes, unless Top is active (then flatten + Top re-render).
 *
 * Eyedroppers read colours with R.sample({ source: 'shown' | 'toolInput', u, v, radius, toolId }):
 * what the viewer shows at a point, or the colour arriving at a tool (R.renderBefore, memoized
 * while a pick is in progress).
 *
 * Emits on UI.state: 'image' (new source), 'frame' (new preview pixels), 'renderError'.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state;
  var THUMB_EDGE = 180;
  var R = UI.renderer = {
    source: null,     // { width, height, data (full-res RGBA8 when kept), opaque, name, sourceWidth, sourceHeight }
    preview: null,    // proxy objects: { img, rgba, width, height, session, imageData }
    inter: null,
    thumb: null,
    imageId: null,
    lastResult: null, // { img, proxy, interactive }
    lastFrame: null,  // { imageData, width, height, interactive, renderMs, encodeMs, totalMs }
    lastInteraction: 0,
    renderCount: 0
  };
  var imageSeq = 0;

  function previewEdge() {
    var dpr = window.devicePixelRatio || 1;
    var scr = window.screen ? Math.max(window.screen.width || 0, window.screen.height || 0) : 0;
    return (scr || 1440) * dpr >= 2560 ? 1600 : 1400;
  }
  R.previewEdge = previewEdge;

  function isOpaque(data) {
    for (var i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
    return true;
  }

  var scratchCtx = null;
  function makeImageData(w, h) {
    if (typeof ImageData === 'function') {
      try { return new ImageData(w, h); } catch (e) { /* fall through */ }
    }
    scratchCtx = scratchCtx || document.createElement('canvas').getContext('2d');
    return scratchCtx.createImageData(w, h);
  }
  R.makeImageData = makeImageData;

  function makeProxy(img, sessionOpts) {
    var rgba = LS.image.toRGBA8(img, { dither: false });
    return {
      img: img,
      rgba: rgba,
      // What the flatten step (Top active) blends toward: the same encoded pixels the
      // encode-time strength uses, so both blends agree exactly.
      original: { data: rgba, components: 4, bitDepth: 8 },
      width: img.width,
      height: img.height,
      session: new LS.Session(img, sessionOpts),
      imageData: null,
      beforeData: null
    };
  }

  function strengthOf(look) { return LS.util.clamp01(LS.util.finite(look && look.strength, 1)); }

  /**
   * Installs a new source image.
   *  src: { width, height, data: RGBA8 (Uint8ClampedArray/Uint8Array), drawable?: canvas/img for fast
   *         pre-shrinking, name, sourceWidth?, sourceHeight? (full size when `data` is itself a proxy),
   *         keepFull?: keep `data` for full-resolution export }
   */
  R.setImage = function (src) {
    var W = src.width | 0, Hh = src.height | 0;
    if (!(W > 0 && Hh > 0) || !src.data || src.data.length < W * Hh * 4) throw new Error('Invalid image data');
    cancelPending();
    var opaque = isOpaque(src.data);
    var srcW = src.sourceWidth || W, srcH = src.sourceHeight || Hh;
    var edge = previewEdge();
    var longEdge = Math.max(W, Hh);
    var base = null;
    if (longEdge > edge * 2 && src.drawable) {
      // Shrink large images with the canvas first (fast, little memory), then area-average
      // the last 2x step in linear light for an accurate proxy.
      var k = (edge * 2) / longEdge;
      var tw = Math.max(1, Math.round(W * k)), th = Math.max(1, Math.round(Hh * k));
      var c = document.createElement('canvas');
      c.width = tw; c.height = th;
      var cx = c.getContext('2d');
      cx.imageSmoothingEnabled = true;
      try { cx.imageSmoothingQuality = 'high'; } catch (e) { /* older engines */ }
      cx.drawImage(src.drawable, 0, 0, tw, th);
      var id = cx.getImageData(0, 0, tw, th);
      base = LS.image.fromInterleaved(id.data, tw, th, { components: 4, bitDepth: 8 });
    } else {
      base = LS.image.fromInterleaved(src.data, W, Hh, { components: 4, bitDepth: 8 });
    }
    if (opaque) base.alpha = null;
    var pImg = LS.image.fitWithin(base, edge);
    var pLong = Math.max(pImg.width, pImg.height);
    var iImg = pLong >= 720 ? LS.image.fitWithin(pImg, Math.round(pLong / 2)) : null;
    var tImg = LS.image.fitWithin(pImg, THUMB_EDGE);

    imageSeq += 1;
    R.imageId = 'img' + imageSeq;
    R.source = {
      width: W, height: Hh, data: src.keepFull ? src.data : null, opaque: opaque,
      name: src.name || 'Image', sourceWidth: srcW, sourceHeight: srcH,
      // whose the image is and its license, which the viewer shows while it is open (the hosted sample photo)
      credit: src.credit || null
    };
    // Photoshop clips the result of a layer's look to that layer, so its transparency
    // applies unchanged (letterbox bars or glow never reach outside it): show it that way.
    R.clipAlpha = !!src.clipToSource && !opaque;
    // Session caches hold intermediate images (12 bytes/pixel each): keep them modest so a
    // 1600 px preview stays well under ~100 MB in the Photoshop WebView.
    R.preview = makeProxy(pImg, { sourceWidth: srcW, sourceHeight: srcH, maxImages: 6, maxLuts: 32 });
    R.inter = iImg ? makeProxy(iImg, { sourceWidth: srcW, sourceHeight: srcH, maxImages: 8, maxLuts: 32 }) : null;
    R.thumb = makeProxy(tImg, { sourceWidth: srcW, sourceHeight: srcH, lutSize: 25, maxImages: 2, maxLuts: 16 });
    R.lastResult = null;
    R.lastFrame = null;
    inputMemo = null;
    S.image = {
      id: R.imageId, name: R.source.name, width: W, height: Hh,
      sourceWidth: srcW, sourceHeight: srcH,
      previewWidth: pImg.width, previewHeight: pImg.height, hasAlpha: !opaque,
      fullAvailable: !!src.keepFull, credit: R.source.credit
    };
    S.emit('image', S.image);
    R.request();
  };

  R.hasImage = function () { return !!R.preview; };

  /** ImageData of the unprocessed preview proxy (the "Before" image). */
  R.beforeImageData = function () {
    var P = R.preview;
    if (!P) return null;
    if (!P.beforeData) {
      P.beforeData = makeImageData(P.width, P.height);
      P.beforeData.data.set(P.rgba);
    }
    return P.beforeData;
  };

  /** RGBA8 + size of what the viewer currently shows (for scopes). */
  R.displayed = function () {
    if (!R.preview) return null;
    if (S.displayMode() === 'before' || !R.lastFrame) {
      return { data: R.preview.rgba, width: R.preview.width, height: R.preview.height, before: true };
    }
    var f = R.lastFrame;
    return { data: f.imageData.data, width: f.width, height: f.height, before: false };
  };

  // ---------------------------------------------------------------------------
  // Scheduling
  // ---------------------------------------------------------------------------
  var pending = null;  // { render, full, encode, fast }
  var rafId = null, settleTimer = null;

  function cancelPending() {
    pending = null;
    if (rafId !== null) { D.caf(rafId); rafId = null; }
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
  }

  /**
   * request()                      full preview render
   * request({ interactive: true }) fast render on the half-size proxy (dragging); a full
   *                                render follows automatically once edits settle
   * request({ encodeOnly: true })  re-encode the last result (strength changes)
   */
  R.request = function (opts) {
    if (!R.preview) return;
    opts = opts || {};
    var job = pending || (pending = { render: false, full: false, encode: false, fast: true });
    if (opts.encodeOnly) {
      job.encode = true;
      job.fast = job.fast && !!opts.fast;
    } else {
      job.render = true;
      if (!opts.interactive || !R.inter) job.full = true;
      if (opts.interactive) {
        R.lastInteraction = D.now();
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(function () {
          settleTimer = null;
          if (R.lastFrame && R.lastFrame.interactive) R.request();
        }, 170);
      }
    }
    if (rafId === null) rafId = D.raf(frame);
  };

  R.isBusy = function () {
    return pending !== null || D.now() - R.lastInteraction < 450;
  };

  function frame() {
    rafId = null;
    var job = pending;
    pending = null;
    if (!job || !R.preview) return;
    if (job.render) renderNow(!job.full);
    else if (job.encode) {
      if (R.lastResult) encode(R.lastFrame ? R.lastFrame.renderMs : 0, job.fast);
      else renderNow(false);
    }
  }

  // The active pass caches its steps (it is the one being edited); `original` is what the
  // strength blend before Top restores from.
  function renderOpts(P) {
    var pass = S.pass();
    return { focusPassId: pass ? pass.id : null, original: P.original };
  }

  function renderNow(interactive) {
    var P = interactive && R.inter ? R.inter : R.preview;
    var t0 = D.now(), img;
    try {
      img = P.session.render(S.look, renderOpts(P));
    } catch (err) {
      onRenderError(err);
      return;
    }
    R.renderCount += 1;
    // flattened: the strength is already inside the image (Top active), so it encodes at 1.
    R.lastResult = { img: img, proxy: P, interactive: P === R.inter, flattened: LS.look.hasActiveTop(S.look) };
    encode(D.now() - t0, P === R.inter);
  }

  function encode(renderMs, fast) {
    var r = R.lastResult;
    if (!r) return;
    var P = r.proxy;
    if (!P.imageData || P.imageData.width !== r.img.width || P.imageData.height !== r.img.height) {
      P.imageData = makeImageData(r.img.width, r.img.height);
    }
    // LS.look.encodeStrength for the look the image was rendered from (re-encoding a strength
    // change only happens without active Top tools).
    var s = r.flattened ? 1 : strengthOf(S.look);
    var t1 = D.now();
    try {
      LS.image.toRGBA8(r.img, { original: P.rgba, strength: s, out: P.imageData.data, dither: fast ? false : undefined });
      if (R.clipAlpha) copyAlpha(P.rgba, P.imageData.data);
    } catch (err) {
      onRenderError(err);
      return;
    }
    var encodeMs = D.now() - t1;
    lastErrorKey = '';
    R.lastFrame = {
      imageData: P.imageData, width: r.img.width, height: r.img.height, interactive: r.interactive,
      renderMs: renderMs || 0, encodeMs: encodeMs, totalMs: (renderMs || 0) + encodeMs
    };
    S.emit('frame', R.lastFrame);
  }

  /**
   * Finds which tool throws, by rendering tools one at a time on the thumbnail proxy: only what
   * the look renders, in its order — the active tools of each effective pass (enabled, above
   * 0%: LS.look.effectivePasses), bottom pass first, then the active Top tools. A failing tool in
   * a hidden pass is never blamed for an error it could not have caused.
   */
  function findCulprit(look) {
    if (!R.thumb) return null;
    var K = LS.look, tools = [];
    K.effectivePasses(look).forEach(function (p) { tools = tools.concat(K.passTools(p)); });
    tools = tools.concat(K.topTools(look)).filter(K.isActiveTool);
    for (var i = 0; i < tools.length; i++) {
      var t = tools[i];
      // A bare one-tool chain: the engine runs it as a plain chain (a Top tool after a no-op flatten).
      try { LS.render(R.thumb.img, { tools: [t] }, { quality: 'preview', lutSize: 17 }); } catch (e) { return { tool: t, error: e }; }
    }
    return null;
  }

  var lastErrorKey = '';
  function onRenderError(err) {
    if (window.console) console.error('[ChimeraFX] preview render failed:', err);
    // The viewer keeps the last good frame, but that result no longer matches the look: drop
    // it so a later strength change re-renders (and reports the error) instead of re-encoding
    // the stale result and making the failure look fixed.
    R.lastResult = null;
    var message = (err && err.message) || String(err);
    var culprit = null;
    try { culprit = findCulprit(S.look); } catch (e) { culprit = null; }
    var name = culprit ? S.toolName(culprit.tool) : '';
    var key = name + '|' + message;
    S.emit('renderError', {
      error: err, message: message, toolId: culprit ? culprit.tool.id : null, toolName: name,
      repeat: key === lastErrorKey
    });
    lastErrorKey = key;
  }

  // Re-render when the look changes.
  S.on('look', function (e) {
    lookRev += 1; // R.sample: the tool-input memo re-checks what it depends on
    if (!e || e.kind === 'meta') return;
    if (e.kind === 'strength') {
      // With active Top tools the strength is blended inside the render (before Top): the
      // session re-runs only the flatten step and the Top tools. Otherwise just re-encode.
      if (LS.look.hasActiveTop(S.look)) R.request({ interactive: !e.final });
      else R.request({ encodeOnly: true, fast: !e.final });
      return;
    }
    if (e.kind === 'pass') {
      // A pass name doesn't change the picture.
      if (e.keys && e.keys.length && e.keys.every(function (k) { return k === 'name'; })) return;
      if (!e.final) { R.request({ interactive: true }); return; }
      R.request();
      return;
    }
    if (e.kind === 'params' && !e.final) { R.request({ interactive: true }); return; }
    // A whole new look (loading a saved look, import) or a saved look stacked as passes can
    // take a few hundred ms at full preview size: show the half-size draft first; the full
    // render follows once clicks settle. Undo/redo stays a direct full render (mostly served
    // from the session cache).
    if ((e.kind === 'replace' && e.source !== 'history') || (e.kind === 'structure' && e.op === 'addLook')) {
      R.request({ interactive: true });
      return;
    }
    R.request();
  });

  // ---------------------------------------------------------------------------
  // Thumbnails (My Looks)
  // ---------------------------------------------------------------------------
  /** Renders `look` (every pass and Top) on the thumbnail proxy. Returns { width, height, data } (RGBA8) or throws. */
  R.renderThumb = function (look) {
    if (!R.thumb) return null;
    var img = R.thumb.session.render(look, { original: R.thumb.original });
    var data = LS.image.toRGBA8(img, { original: R.thumb.rgba, strength: LS.look.encodeStrength(look), dither: false });
    if (R.clipAlpha) copyAlpha(R.thumb.rgba, data);
    return { width: img.width, height: img.height, data: data };
  };

  // ---------------------------------------------------------------------------
  // Access for tools that sample the picture (eyedroppers)
  // ---------------------------------------------------------------------------
  /**
   * The ChimeraFX.Session of a proxy: 'preview' (default), 'interactive' or 'thumb', or null
   * before an image is set. Images it returns are cached and read-only. Pass
   * R.renderOptions(which) to session.render / renderBefore / renderUpTo.
   */
  R.sessionFor = function (which) {
    var P = proxyFor(which);
    return P ? P.session : null;
  };
  /** The render options the Studio uses for a proxy: { focusPassId, original }. */
  R.renderOptions = function (which) {
    var P = proxyFor(which);
    return P ? renderOpts(P) : null;
  };
  function proxyFor(which) { return which === 'interactive' ? (R.inter || R.preview) : (which === 'thumb' ? R.thumb : R.preview); }

  /**
   * The image tool `toolId` receives as its input, on the preview proxy (or `which`): the
   * input of its pass run through the pass's tools before it, or for a Top tool the finished
   * passes blended by the strength and the Top tools before it (Session.renderBefore). Returns
   * a read-only linear ChimeraFX.Image (encode with strength 1, e.g. toRGBA8(img)), or null
   * when there is no image. An unknown id gives the whole look. Throws if a tool fails.
   */
  R.renderBefore = function (toolId, which) {
    var P = proxyFor(which);
    if (!P || !S.look) return null;
    return P.session.renderBefore(S.look, toolId, renderOpts(P));
  };

  // ---------------------------------------------------------------------------
  // Sampling (eyedroppers: UI.viewer.startEyedropper reads colours through R.sample)
  // ---------------------------------------------------------------------------
  var lookRev = 0;        // bumped by every 'look' event: a cheap check that the memo below is current
  var inputMemo = null;   // { imageId, toolId, rev, key, img }: the tool input of the pick in progress

  function passSig(p) {
    var K = LS.look;
    return [p.enabled !== false, K.passOpacity(p), K.passBlend(p), K.passSource(p), K.passTools(p)];
  }
  /**
   * What the input of tool `toolId` depends on, as a string: the passes below its pass and its
   * pass's earlier tools, or for a Top tool every pass, the strength and the earlier Top tools.
   * The tool's own params and everything after it are left out, so live edits of the tool being
   * picked for keep the memo. null when the tool is not in the look.
   */
  function inputKey(toolId) {
    var K = LS.look, look = S.look, passes = K.passesOf(look), i, k;
    for (k = 0; k < passes.length; k++) {
      var tools = K.passTools(passes[k]);
      for (i = 0; i < tools.length; i++) {
        if (tools[i].id === toolId) return LS.util.stableStringify({ below: passes.slice(0, k).map(passSig), source: K.passSource(passes[k]), before: tools.slice(0, i) });
      }
    }
    var top = K.topTools(look);
    for (i = 0; i < top.length; i++) {
      if (top[i].id === toolId) return LS.util.stableStringify({ strength: look.strength, passes: passes.map(passSig), before: top.slice(0, i) });
    }
    return null;
  }
  /** The image tool `toolId` receives (R.renderBefore on the preview proxy), memoized while it stays current. */
  function toolInputImage(toolId) {
    var P = R.preview, m = inputMemo;
    if (!P || !S.look || !toolId) return null;
    if (m && m.toolId === toolId && m.imageId === R.imageId && m.rev === lookRev) return m.img;
    var key = inputKey(toolId);
    if (key === null) return null;
    if (m && m.toolId === toolId && m.imageId === R.imageId && m.key === key) { m.rev = lookRev; return m.img; }
    var img = P.session.renderBefore(S.look, toolId, renderOpts(P));
    inputMemo = { imageId: R.imageId, toolId: toolId, rev: lookRev, key: key, img: img };
    return img;
  }

  // The patch of a sample: radius r (pixels of the buffer sampled) around (u, v), clipped to the image.
  function patchOf(W, Hh, u, v, r) {
    var x = Math.min(W - 1, Math.floor(u * W)), y = Math.min(Hh - 1, Math.floor(v * Hh)), rr = Math.max(0, Math.round(r));
    return { x: x, y: y, x0: Math.max(0, x - rr), x1: Math.min(W - 1, x + rr), y0: Math.max(0, y - rr), y1: Math.min(Hh - 1, y + rr) };
  }
  function finishSample(acc, n, b, source, side) {
    if (!n) return null;
    var C = LS.color, lin = [acc[0] / n, acc[1] / n, acc[2] / n];
    var disp = [C.toDisplay(lin[0]), C.toDisplay(lin[1]), C.toDisplay(lin[2])];
    return { display: disp, linear: lin, hex: C.rgbToHex(disp[0], disp[1], disp[2]), source: source, side: side, x: b.x, y: b.y, count: n };
  }
  /** Mean of an RGBA8 (display) patch, averaged in linear light; fully transparent pixels are skipped. */
  function sampleRGBA(data, W, Hh, u, v, r, side) {
    var b = patchOf(W, Hh, u, v, r), dec = LS.color.decodeTable8(), acc = [0, 0, 0], n = 0;
    for (var y = b.y0; y <= b.y1; y++) {
      for (var x = b.x0; x <= b.x1; x++) {
        var i = (y * W + x) * 4;
        if (data[i + 3] === 0) continue;
        acc[0] += dec[data[i]]; acc[1] += dec[data[i + 1]]; acc[2] += dec[data[i + 2]]; n++;
      }
    }
    return finishSample(acc, n, b, 'shown', side);
  }
  /** Mean of a linear ChimeraFX.Image patch; pixels with alpha 0 are skipped. */
  function sampleLinear(img, u, v, r) {
    var W = img.width, b = patchOf(W, img.height, u, v, r), rgb = img.rgb, al = img.alpha, acc = [0, 0, 0], n = 0;
    for (var y = b.y0; y <= b.y1; y++) {
      for (var x = b.x0; x <= b.x1; x++) {
        var p = y * W + x;
        if (al && !(al[p] > 0)) continue;
        acc[0] += rgb[p * 3]; acc[1] += rgb[p * 3 + 1]; acc[2] += rgb[p * 3 + 2]; n++;
      }
    }
    return finishSample(acc, n, b, 'toolInput', null);
  }
  /** Which image the viewer shows at u (0..1 across the image): Before / After, or the side of the Split divider. */
  function sideAt(u) {
    var mode = S.displayMode();
    if (mode === 'before') return 'before';
    if (mode !== 'split') return 'after';
    var V = UI.viewer;
    return V && typeof V.sideAt === 'function' ? V.sideAt(u) : 'after';
  }

  /**
   * Samples the picture for an eyedropper: { display: [r, g, b], linear: [r, g, b], hex, source,
   * side, x, y, count } (display values may exceed 1 for HDR; hex is clamped), or null (no image,
   * u/v outside 0..1, only transparent pixels, unknown tool).
   *  o.source  'shown' (default): what the viewer displays at that point — the original in Before,
   *            the rendered frame in After, either side of the Split divider (o.side forces one);
   *            'toolInput': the colour arriving at tool o.toolId (R.renderBefore on the preview
   *            proxy, memoized while the look before the tool stays the same, so drags are cheap).
   *  o.u, o.v  image coordinates 0..1; o.radius: preview pixels around the point (default 2: a 5×5
   *            mean, in linear light), the same image area at any zoom and on the half-size draft.
   *  o.snapshot  an R.snapshot() to read 'shown' After pixels from (a drag reads the frame that was
   *            on screen when it started, so edits made by the pick don't feed back).
   */
  R.sample = function (o) {
    o = o || {};
    var P = R.preview;
    if (!P) return null;
    var u = +o.u, v = +o.v;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    var radius = typeof o.radius === 'number' && o.radius >= 0 ? o.radius : 2;
    if (o.source === 'toolInput') {
      var img = toolInputImage(o.toolId);
      return img ? sampleLinear(img, u, v, radius * img.width / P.width) : null;
    }
    var side = o.side === 'before' || o.side === 'after' ? o.side : sideAt(u);
    var f = o.snapshot || (R.lastFrame ? { data: R.lastFrame.imageData.data, width: R.lastFrame.width, height: R.lastFrame.height } : null);
    if (side === 'before' || !f) return sampleRGBA(P.rgba, P.width, P.height, u, v, radius, 'before');
    return sampleRGBA(f.data, f.width, f.height, u, v, radius * f.width / P.width, 'after');
  };
  /** A copy of the frame on screen ({ data, width, height }) for R.sample's o.snapshot; null before the first frame. */
  R.snapshot = function () {
    var f = R.lastFrame;
    return f && f.imageData ? { data: new Uint8ClampedArray(f.imageData.data), width: f.width, height: f.height } : null;
  };
  /** Drops the memoized tool input (the viewer calls it when an eyedropper ends). */
  R.releaseSamples = function () { inputMemo = null; };

  /** Copies the alpha channel of RGBA buffer `src` into `dst` (same size). */
  function copyAlpha(src, dst) {
    for (var i = 3; i < dst.length; i += 4) dst[i] = src[i];
  }
  R.thumbSize = function () { return R.thumb ? { width: R.thumb.width, height: R.thumb.height } : null; };
  R.thumbOriginal = function () { return R.thumb ? { width: R.thumb.width, height: R.thumb.height, data: R.thumb.rgba } : null; };

  // ---------------------------------------------------------------------------
  // Full-resolution export (standalone browser mode)
  // ---------------------------------------------------------------------------
  R.canExportFull = function () { return !!(R.source && R.source.data); };

  /**
   * Renders the look on the full-resolution source.
   * Returns { promise: Promise<{ width, height, data: Uint8ClampedArray }>, cancel() }.
   * opts.onProgress(fraction, label)
   */
  R.exportFull = function (look, opts) {
    opts = opts || {};
    var cancelled = false;
    function cancelError() { var e = new Error('Export cancelled'); e.cancelled = true; return e; }
    function tick() { return new Promise(function (r) { setTimeout(r, 30); }); }
    var src = R.source;
    var promise;
    if (!src || !src.data) {
      promise = Promise.reject(new Error('The full-resolution image is not available.'));
    } else {
      var lookCopy = S.clone(look);
      var strength = LS.look.encodeStrength(lookCopy);
      promise = tick().then(function () {
        if (cancelled) throw cancelError();
        if (opts.onProgress) opts.onProgress(0, 'Preparing');
        var img = LS.image.fromInterleaved(src.data, src.width, src.height, { components: 4, bitDepth: 8 });
        if (src.opaque) img.alpha = null;
        // In place: passes reading the original and the strength blend before Top re-decode
        // it from the source pixels instead of keeping a float copy.
        return LS.renderAsync(img, lookCopy, {
          quality: 'final', inPlace: true, original: { data: src.data, components: 4, bitDepth: 8 },
          onProgress: function (f, label) { if (opts.onProgress) opts.onProgress(f * 0.92, label); },
          isCancelled: function () { return cancelled; }
        });
      }).then(function (img) {
        if (cancelled) throw cancelError();
        if (opts.onProgress) opts.onProgress(0.93, 'Encoding');
        return tick().then(function () {
          if (cancelled) throw cancelError();
          var out = LS.image.toRGBA8(img, { original: src.data, strength: strength });
          return { width: img.width, height: img.height, data: out };
        });
      });
    }
    return { promise: promise, cancel: function () { cancelled = true; } };
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/40-viewer.js ---- */
/*
 * ChimeraFX Studio — image viewer (UI.viewer).
 *
 * A HiDPI canvas showing the preview proxy:
 *   - Fit / 100% (1 preview pixel = 1 device pixel) / wheel + pinch zoom around the cursor
 *   - pan with Space-drag, middle-drag, or a plain drag when the image is larger than the view
 *   - Before / Split / After; in Split the divider (and any plain drag on the image) moves the wipe
 *   - "\" held shows Before (state.holdBefore)
 *   - draggable crosshair handles for every visible 'point' param of the selected tool
 *   - small HUD with preview size and render time
 *   - the eyedropper (V.startEyedropper): crosshair, a ring showing the colour under the
 *     pointer, a hint pill; click (or drag, opts.multi) samples through UI.renderer.sample
 *
 * Zoom is expressed in device pixels per preview pixel.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var V = UI.viewer = {};

  var root, stage, canvas, ctx, overlay, handlesEl, divider, labelBefore, labelAfter, holdBadge;
  var hud, hudSize, hudTime, creditEl, loadingEl, loadingText, loadingBar;
  var dpr = 1, cw = 0, ch = 0, cssW = 0, cssH = 0;
  var imgW = 0, imgH = 0;
  var zoom = 1, cx = 0, cy = 0, fitMode = true;
  var split = 0.5;
  var beforeCanvas = null, afterCanvas = null, afterInteractive = false, hasAfter = false;
  var checker = null;
  var spaceDown = false, hovering = false;
  var drag = null;
  var handleEls = [];
  var ZOOM_STEPS = [0.05, 0.0625, 0.083, 0.125, 0.167, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];
  var MAX_ZOOM = 16;

  // ---------------------------------------------------------------------------
  // Geometry
  // ---------------------------------------------------------------------------
  function padDev() { return 14 * dpr; }
  function fitZoom() {
    if (!imgW || !cw) return 1;
    var p = padDev();
    return Math.max(0.01, Math.min((cw - 2 * p) / imgW, (ch - 2 * p) / imgH));
  }
  function minZoom() { return Math.min(fitZoom(), 1) * 0.25; }

  /** Image rectangle in device pixels. */
  function imageRect() {
    var w = imgW * zoom, hh = imgH * zoom;
    var x = cw / 2 - cx * zoom, y = ch / 2 - cy * zoom;
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) };
  }
  V.imageRect = imageRect;

  function canPan() {
    if (!imgW) return false;
    return imgW * zoom > cw + 1 || imgH * zoom > ch + 1;
  }

  function clampPan() {
    var hw = cw / 2 / zoom, hh = ch / 2 / zoom;
    if (imgW * zoom <= cw) cx = imgW / 2; else cx = D.clamp(cx, hw, imgW - hw);
    if (imgH * zoom <= ch) cy = imgH / 2; else cy = D.clamp(cy, hh, imgH - hh);
  }

  function emitZoom() {
    S.setZoomInfo({ zoom: zoom, fit: fitMode, percent: Math.round(zoom * 100) });
  }

  V.fit = function () {
    fitMode = true;
    zoom = fitZoom();
    cx = imgW / 2; cy = imgH / 2;
    requestDraw();
    emitZoom();
  };

  /** Zooms to `z` keeping the image point under (ax, ay) (device px; default center) fixed. */
  function zoomTo(z, ax, ay) {
    if (!imgW) return;
    z = D.clamp(z, minZoom(), MAX_ZOOM);
    if (ax === undefined) { ax = cw / 2; ay = ch / 2; }
    var ix = cx + (ax - cw / 2) / zoom, iy = cy + (ay - ch / 2) / zoom;
    zoom = z;
    cx = ix - (ax - cw / 2) / zoom;
    cy = iy - (ay - ch / 2) / zoom;
    fitMode = false;
    clampPan();
    requestDraw();
    emitZoom();
  }
  V.zoomTo = zoomTo;

  function stepZoom(dir, ax, ay) {
    var i, z = zoom;
    if (dir > 0) { for (i = 0; i < ZOOM_STEPS.length; i++) if (ZOOM_STEPS[i] > z * 1.01) { zoomTo(ZOOM_STEPS[i], ax, ay); return; } zoomTo(MAX_ZOOM, ax, ay); }
    else { for (i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < z * 0.99) { zoomTo(ZOOM_STEPS[i], ax, ay); return; } zoomTo(minZoom(), ax, ay); }
  }

  function onZoomRequest(z) {
    if (z === 'fit') V.fit();
    else if (z === 'in') stepZoom(1);
    else if (z === 'out') stepZoom(-1);
    else if (typeof z === 'number' && z > 0) zoomTo(z);
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------
  var drawQueued = false;
  function requestDraw() {
    if (drawQueued) return;
    drawQueued = true;
    D.raf(function () { drawQueued = false; draw(); });
  }
  V.redraw = requestDraw;

  function checkerPattern() {
    if (checker) return checker;
    var s = Math.max(6, Math.round(6 * dpr)), c = document.createElement('canvas');
    c.width = c.height = s * 2;
    var x = c.getContext('2d');
    x.fillStyle = '#2a2b30'; x.fillRect(0, 0, s * 2, s * 2);
    x.fillStyle = '#1f2024'; x.fillRect(0, 0, s, s); x.fillRect(s, s, s, s);
    checker = ctx.createPattern(c, 'repeat');
    return checker;
  }

  function drawSource(src, r, interactive) {
    var eff = r.w / src.width;
    ctx.imageSmoothingEnabled = interactive || eff < 2;
    try { ctx.imageSmoothingQuality = 'high'; } catch (e) { /* ignore */ }
    ctx.drawImage(src, 0, 0, src.width, src.height, r.x, r.y, r.w, r.h);
  }

  function draw() {
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    if (!imgW || !beforeCanvas) { updateOverlay(); return; }
    var r = imageRect();
    if (S.image && S.image.hasAlpha) {
      ctx.fillStyle = checkerPattern();
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    var mode = S.displayMode();
    var after = hasAfter ? afterCanvas : beforeCanvas;
    if (mode === 'before') {
      drawSource(beforeCanvas, r, false);
    } else if (mode === 'after') {
      drawSource(after, r, hasAfter && afterInteractive);
    } else {
      var sx = Math.round(cw * split);
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, sx, ch); ctx.clip();
      drawSource(beforeCanvas, r, false);
      ctx.restore();
      ctx.save();
      ctx.beginPath(); ctx.rect(sx, 0, cw - sx, ch); ctx.clip();
      drawSource(after, r, hasAfter && afterInteractive);
      ctx.restore();
    }
    // Thin frame around the image.
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
    updateOverlay();
  }

  function updateOverlay() {
    var mode = S.displayMode();
    var splitOn = mode === 'split' && !!imgW;
    root.classList.toggle('is-split', splitOn);
    root.classList.toggle('is-before', mode === 'before');
    root.classList.toggle('can-pan', canPan() || spaceDown);
    root.classList.toggle('is-space', spaceDown);
    holdBadge.style.display = S.holdBefore ? '' : 'none';
    if (splitOn) {
      var x = Math.round(cssW * split);
      divider.style.transform = 'translateX(' + x + 'px)';
      divider.setAttribute('aria-valuenow', String(Math.round(split * 100)));
      labelBefore.style.transform = 'translateX(' + Math.max(8, x - 8 - labelBefore.offsetWidth) + 'px)';
      labelAfter.style.transform = 'translateX(' + Math.min(cssW - 8 - labelAfter.offsetWidth, x + 8) + 'px)';
      labelBefore.style.opacity = x < labelBefore.offsetWidth + 24 ? '0' : '';
      labelAfter.style.opacity = x > cssW - labelAfter.offsetWidth - 24 ? '0' : '';
    }
    positionHandles();
  }

  // ---------------------------------------------------------------------------
  // Point handles
  // ---------------------------------------------------------------------------
  function pointSpecs() {
    var tool = S.selectedTool(), def = tool && S.def(tool);
    if (!tool || !def) return { tool: null, specs: [] };
    var specs = def.params.filter(function (p) { return p.type === 'point' && S.paramVisible(p, tool.params); });
    return { tool: tool, specs: specs };
  }

  function rebuildHandles() {
    var ps = pointSpecs();
    var sig = ps.tool ? ps.tool.id + ':' + ps.specs.map(function (s) { return s.key; }).join(',') : '';
    if (handlesEl.getAttribute('data-sig') === sig) { positionHandles(); return; }
    handlesEl.setAttribute('data-sig', sig);
    D.empty(handlesEl);
    handleEls = ps.specs.map(function (spec) {
      var label = spec.label || D.humanize(spec.key);
      var el = h('button', { type: 'button', class: 'pt-handle', title: label + ' — drag to move (arrow keys nudge)', 'aria-label': label },
        h('span', { class: 'pt-ring' }), h('span', { class: 'pt-cross' }), h('span', { class: 'pt-label' }, label));
      el._spec = spec;
      el.addEventListener('pointerdown', onHandleDown);
      el.addEventListener('keydown', onHandleKey);
      handlesEl.appendChild(el);
      return el;
    });
    positionHandles();
  }

  function positionHandles() {
    if (!handleEls.length) return;
    var tool = S.selectedTool();
    if (!tool || !imgW) { handleEls.forEach(function (el) { el.style.display = 'none'; }); return; }
    var r = imageRect();
    handleEls.forEach(function (el) {
      var p = tool.params[el._spec.key] || { x: 0.5, y: 0.5 };
      var x = (r.x + p.x * r.w) / dpr, y = (r.y + p.y * r.h) / dpr;
      var inside = x > -20 && y > -20 && x < cssW + 20 && y < cssH + 20;
      el.style.display = inside ? '' : 'none';
      el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
      el.classList.toggle('is-disabled', tool.enabled === false);
      el.setAttribute('aria-label', (el._spec.label || el._spec.key) + ' x ' + p.x.toFixed(2) + ', y ' + p.y.toFixed(2));
    });
  }

  function pointFromEvent(e, offX, offY) {
    var rect = canvas.getBoundingClientRect();
    var r = imageRect();
    var px = (e.clientX - rect.left - (offX || 0)) * dpr, py = (e.clientY - rect.top - (offY || 0)) * dpr;
    return { x: D.clamp((px - r.x) / r.w, -0.5, 1.5), y: D.clamp((py - r.y) / r.h, -0.5, 1.5) };
  }

  function onHandleDown(e) {
    if (e.button !== 0) return;
    var el = e.currentTarget, tool = S.selectedTool();
    if (!tool) return;
    e.preventDefault();
    e.stopPropagation();
    el.focus();
    var rect = canvas.getBoundingClientRect(), r = imageRect();
    var p = tool.params[el._spec.key] || { x: 0.5, y: 0.5 };
    var hx = rect.left + (r.x + p.x * r.w) / dpr, hy = rect.top + (r.y + p.y * r.h) / dpr;
    drag = { kind: 'point', el: el, toolId: tool.id, key: el._spec.key, offX: e.clientX - hx, offY: e.clientY - hy, pointerId: e.pointerId, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    el.classList.add('is-dragging');
    root.classList.add('is-dragging-point');
    el.addEventListener('pointermove', onHandleMove);
    el.addEventListener('pointerup', onHandleUp);
    el.addEventListener('pointercancel', onHandleUp);
  }
  function onHandleMove(e) {
    if (!drag || drag.kind !== 'point' || e.pointerId !== drag.pointerId) return;
    drag.moved = true;
    var p = pointFromEvent(e, drag.offX, drag.offY);
    S.setParam(drag.toolId, drag.key, { x: p.x, y: p.y }, { final: false, source: 'viewer' });
  }
  function onHandleUp(e) {
    if (!drag || drag.kind !== 'point') return;
    var el = drag.el, d = drag;
    drag = null;
    el.classList.remove('is-dragging');
    root.classList.remove('is-dragging-point');
    el.removeEventListener('pointermove', onHandleMove);
    el.removeEventListener('pointerup', onHandleUp);
    el.removeEventListener('pointercancel', onHandleUp);
    try { el.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    var tool = S.getTool(d.toolId);
    if (d.moved && tool) S.setParam(d.toolId, d.key, tool.params[d.key], { final: true, source: 'viewer' });
  }
  function onHandleKey(e) {
    var dx = 0, dy = 0, step = e.shiftKey ? 0.05 : (e.altKey ? 0.002 : 0.01);
    if (e.key === 'ArrowLeft') dx = -step; else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step; else if (e.key === 'ArrowDown') dy = step;
    else return;
    e.preventDefault();
    e.stopPropagation();
    var tool = S.selectedTool(), key = e.currentTarget._spec.key;
    if (!tool) return;
    var p = tool.params[key] || { x: 0.5, y: 0.5 };
    S.setParam(tool.id, key, { x: D.clamp(p.x + dx, -0.5, 1.5), y: D.clamp(p.y + dy, -0.5, 1.5) }, { final: true, source: 'viewer' });
  }

  // ---------------------------------------------------------------------------
  // Pointer: pan / split wipe
  // ---------------------------------------------------------------------------
  function localDev(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * dpr, y: (e.clientY - rect.top) * dpr, cssX: e.clientX - rect.left };
  }

  function onPointerDown(e) {
    if (!imgW) return;
    var pan = e.button === 1 || (e.button === 0 && (spaceDown || canPan()));
    var wipe = !pan && e.button === 0 && S.displayMode() === 'split';
    if (!pan && !wipe) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (canvas.focus) { try { canvas.focus({ preventScroll: true }); } catch (err2) { canvas.focus(); } }
    if (pan) {
      drag = { kind: 'pan', x: e.clientX, y: e.clientY, cx: cx, cy: cy, pointerId: e.pointerId };
      root.classList.add('is-panning');
    } else {
      drag = { kind: 'split', pointerId: e.pointerId };
      setSplitFromEvent(e);
      root.classList.add('is-wiping');
    }
  }
  function onPointerMove(e) {
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.kind === 'pan') {
      cx = drag.cx - (e.clientX - drag.x) * dpr / zoom;
      cy = drag.cy - (e.clientY - drag.y) * dpr / zoom;
      fitMode = false;
      clampPan();
      requestDraw();
    } else if (drag.kind === 'split') {
      setSplitFromEvent(e);
    }
  }
  function onPointerUp(e) {
    if (!drag || drag.pointerId !== e.pointerId || (drag.kind !== 'pan' && drag.kind !== 'split')) return;
    if (drag.kind === 'pan') emitZoom();
    var held = drag.el || canvas; // the eyedropper layer pans too
    drag = null;
    root.classList.remove('is-panning');
    root.classList.remove('is-wiping');
    try { held.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }

  function setSplitFromEvent(e) {
    var rect = root.getBoundingClientRect();
    split = D.clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    requestDraw();
  }

  function onDividerDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    drag = { kind: 'divider', pointerId: e.pointerId };
    try { divider.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    root.classList.add('is-wiping');
  }
  function onDividerMove(e) {
    if (!drag || drag.kind !== 'divider' || drag.pointerId !== e.pointerId) return;
    setSplitFromEvent(e);
  }
  function onDividerUp(e) {
    if (!drag || drag.kind !== 'divider') return;
    drag = null;
    root.classList.remove('is-wiping');
    try { divider.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
  function onDividerKey(e) {
    var step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === 'ArrowLeft') split = Math.max(0, split - step);
    else if (e.key === 'ArrowRight') split = Math.min(1, split + step);
    else if (e.key === 'Home') split = 0;
    else if (e.key === 'End') split = 1;
    else return;
    e.preventDefault();
    requestDraw();
  }

  function onWheel(e) {
    if (!imgW) return;
    e.preventDefault();
    var p = localDev(e);
    var dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= 400;
    var k = e.ctrlKey ? 0.01 : 0.0022; // ctrlKey = trackpad pinch in Chromium
    var factor = Math.exp(-D.clamp(dy, -250, 250) * k);
    zoomTo(zoom * factor, p.x, p.y);
  }

  // Safari / WKWebView trackpad pinch.
  var gestureZoom = 1;
  function onGestureStart(e) { e.preventDefault(); gestureZoom = zoom; }
  function onGestureChange(e) {
    e.preventDefault();
    var rect = canvas.getBoundingClientRect();
    var x = (typeof e.clientX === 'number' ? e.clientX - rect.left : rect.width / 2) * dpr;
    var y = (typeof e.clientY === 'number' ? e.clientY - rect.top : rect.height / 2) * dpr;
    zoomTo(gestureZoom * e.scale, x, y);
  }

  function onDblClick(e) {
    if (!imgW) return;
    var p = localDev(e);
    var fz = fitZoom();
    if (fitMode || Math.abs(zoom - fz) < 0.01) zoomTo(1, p.x, p.y);
    else V.fit();
  }

  function onKeyDown(e) {
    if (e.code !== 'Space' && e.key !== ' ') return;
    if (!hovering || D.isTyping(e.target) || D.modalOpen()) return;
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; updateOverlay(); }
  }
  function onKeyUp(e) {
    if (e.code !== 'Space' && e.key !== ' ') return;
    if (spaceDown) { spaceDown = false; updateOverlay(); }
  }

  // ---------------------------------------------------------------------------
  // Size
  // ---------------------------------------------------------------------------
  function resize() {
    var rect = stage.getBoundingClientRect();
    var nd = window.devicePixelRatio || 1;
    var nw = Math.max(1, Math.round(rect.width * nd)), nh = Math.max(1, Math.round(rect.height * nd));
    if (nw === cw && nh === ch && nd === dpr) return;
    var wasFit = fitMode;
    if (nd !== dpr) { zoom = zoom * nd / dpr; checker = null; }
    dpr = nd; cw = nw; ch = nh; cssW = rect.width; cssH = rect.height;
    canvas.width = cw; canvas.height = ch;
    if (wasFit) { zoom = fitZoom(); cx = imgW / 2; cy = imgH / 2; } else clampPan();
    draw();
    emitZoom();
  }

  // ---------------------------------------------------------------------------
  // Image + frames
  // ---------------------------------------------------------------------------
  function putInto(cnv, imageData) {
    if (cnv.width !== imageData.width || cnv.height !== imageData.height) {
      cnv.width = imageData.width;
      cnv.height = imageData.height;
    }
    cnv.getContext('2d').putImageData(imageData, 0, 0);
  }

  /**
   * The open image's credit, bottom right: its title (linked to where it was published), its
   * author and its license (linked), as a Creative Commons license asks of whoever shows the work.
   * credit: { title, author, source, license, licenseUrl } (links https only), or nothing.
   */
  function showCredit(credit) {
    D.empty(creditEl);
    if (!credit || !credit.title || !credit.author || !credit.license) { creditEl.style.display = 'none'; return; }
    var link = function (href, text) {
      return /^https:\/\//.test(href || '') ? h('a', { href: href, target: '_blank', rel: 'noopener noreferrer' }, text) : document.createTextNode(text);
    };
    creditEl.appendChild(link(credit.source, '“' + credit.title + '”'));
    creditEl.appendChild(document.createTextNode(' by ' + credit.author + ', '));
    creditEl.appendChild(link(credit.licenseUrl, credit.license));
    creditEl.setAttribute('title', '“' + credit.title + '” by ' + credit.author + ', ' + credit.license +
      (/\bND\b/.test(credit.license) ? '. Share it only as it is: a version with a look needs the photographer’s permission.' : ''));
    creditEl.style.display = '';
  }

  function onImage(info) {
    imgW = info.previewWidth;
    imgH = info.previewHeight;
    beforeCanvas = beforeCanvas || document.createElement('canvas');
    afterCanvas = afterCanvas || document.createElement('canvas');
    putInto(beforeCanvas, UI.renderer.beforeImageData());
    hasAfter = false;
    hudSize.textContent = info.previewWidth + ' × ' + info.previewHeight +
      (info.sourceWidth !== info.previewWidth ? '  ·  source ' + info.sourceWidth + ' × ' + info.sourceHeight : '');
    showCredit(info.credit);
    V.setLoading(null);
    root.classList.add('has-image');
    V.fit();
  }

  function onFrame(f) {
    if (!afterCanvas || !f || !f.imageData) return;
    putInto(afterCanvas, f.imageData);
    afterInteractive = !!f.interactive;
    hasAfter = true;
    var ms = f.totalMs;
    hudTime.textContent = (ms < 10 ? ms.toFixed(1) : Math.round(ms)) + ' ms' + (f.interactive ? ' · draft' : '');
    hud.classList.toggle('is-draft', !!f.interactive);
    hud.classList.toggle('is-slow', ms > 120);
    draw();
  }

  // ---------------------------------------------------------------------------
  // Eyedropper
  // ---------------------------------------------------------------------------
  var eye = null;          // the pick in progress (one at a time)
  var EYE_STEP = 3;        // css px the pointer moves before a drag samples again
  var EYE_MAX = 600;       // samples a drag keeps (opts.multi)

  /** Which image the viewer shows at u (0..1 across the image): 'before' or 'after' (Split: the divider's side). */
  V.sideAt = function (u) {
    var mode = S.displayMode();
    if (mode !== 'split') return mode === 'before' ? 'before' : 'after';
    if (!imgW || !cw) return 'after';
    var r = imageRect();
    return r.x + u * r.w < Math.round(cw * split) ? 'before' : 'after';
  };

  /**
   * Starts the eyedropper: a crosshair over the image, a hint pill (opts.title, opts.label,
   * "Esc to cancel") and a ring showing the colour under the pointer, sampled the way the pick
   * will be. A click samples a small patch (opts.radius preview pixels, default 2: image space,
   * the same at any zoom); a drag reports non-final samples as it goes (opts.multi: a growing
   * list of samples, else the latest one) and the final one on release. While the button is held,
   * 'shown' samples read the frame from the moment it went down, so edits the pick makes can't
   * feed back. One-shot: it ends after the final sample (Alt-click keeps it for another pick).
   * Esc, a right-click, deselecting opts.toolId, removing it, replacing the look or a new image
   * cancel it (onCancel). onEnd runs once however it ends. Space-drag / middle-drag still pan,
   * the wheel still zooms. Starting another eyedropper cancels this one.
   *  opts: { title, label, from: 'shown' | 'input' ('input' = the colour arriving at opts.toolId),
   *          toolId, multi, radius, onSample(sample | samples, { final }), onCancel(), onEnd() }
   * A sample is UI.renderer.sample()'s { display, linear, hex, … }. Returns { cancel(), active() },
   * or null before the viewer is set up.
   */
  V.startEyedropper = function (opts) {
    opts = opts || {};
    if (!root || !stage) return null;
    if (eye) endEyedropper(eye, true);
    var d = {
      opts: opts,
      source: opts.from === 'input' || opts.from === 'toolInput' ? 'toolInput' : 'shown',
      toolId: opts.toolId || null,
      radius: typeof opts.radius === 'number' && opts.radius >= 0 ? opts.radius : 2,
      gesture: null, offs: [], warm: null, rightDown: false
    };
    d.hex = h('span', { class: 'eyedrop-hex' });
    d.ring = h('div', { class: 'eyedrop-ring', 'aria-hidden': 'true' }, d.hex);
    d.layer = h('div', { class: 'eyedrop-layer' }, d.ring);
    d.count = h('span', { class: 'eyedrop-count' });
    d.hint = h('div', { class: 'eyedrop-hint', role: 'status' },
      opts.title ? h('b', { class: 'eyedrop-title' }, opts.title) : null,
      h('span', { class: 'eyedrop-label' }, opts.label || 'Click a color in the image'),
      d.count,
      // In Photoshop, Esc may close the whole Studio window (docs/PHOTOSHOP.md, Limits), so
      // the hint offers the right-click there; Esc still cancels wherever it reaches the page.
      h('span', { class: 'eyedrop-esc' }, UI.host && UI.host.kind === 'photoshop' ? 'Right-click to cancel' : 'Esc to cancel'));
    stage.appendChild(d.layer);
    root.appendChild(d.hint);
    root.classList.add('is-eyedropping');

    function listen(target, type, fn, capture) {
      target.addEventListener(type, fn, !!capture);
      d.offs.push(function () { target.removeEventListener(type, fn, !!capture); });
    }
    listen(d.layer, 'pointerdown', function (e) { eyeDown(d, e); });
    listen(d.layer, 'pointermove', function (e) { eyeMove(d, e); });
    listen(d.layer, 'pointerup', function (e) { eyeUp(d, e, false); });
    listen(d.layer, 'pointercancel', function (e) { eyeUp(d, e, true); });
    // A hover queued for the next frame would show the ring again after the pointer left.
    listen(d.layer, 'pointerleave', function () { if (!d.gesture) { d.hover.cancel(); d.ring.classList.remove('is-on'); } });
    listen(d.layer, 'contextmenu', function (e) { e.preventDefault(); endEyedropper(d, true); });
    // Capture on window: ahead of the colour popover's own Esc (which would close it).
    listen(window, 'keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      endEyedropper(d, true);
    }, true);
    d.offs.push(S.on('select', function () { if (d.toolId && S.selectedId !== d.toolId) endEyedropper(d, true); }));
    d.offs.push(S.on('look', function (e) {
      if (e && e.kind === 'replace') endEyedropper(d, true);
      else if (d.toolId && !S.getTool(d.toolId)) endEyedropper(d, true);
    }));
    d.offs.push(S.on('image', function () { endEyedropper(d, true); }));
    d.hover = D.rafThrottle(function (p) { if (eye === d && !d.gesture) paintRing(d, p, eyeSample(d, p)); });
    d.live = D.rafThrottle(function () { if (eye === d && d.gesture && d.gesture.moved) emitSample(d, false); });
    eye = d;
    // Render the tool input now, so the first hover and click don't wait for it.
    if (d.source === 'toolInput') d.warm = setTimeout(function () { d.warm = null; if (eye === d) eyeSample(d, { u: 0.5, v: 0.5, inside: true }); }, 30);
    d.api = { cancel: function () { if (eye === d) endEyedropper(d, true); }, active: function () { return eye === d; } };
    S.emit('eyedropper', { active: true, toolId: d.toolId });
    return d.api;
  };
  V.cancelEyedropper = function () { if (eye) endEyedropper(eye, true); };
  V.eyedropperActive = function () { return !!eye; };

  function endEyedropper(d, cancelled) {
    if (eye !== d) return;
    eye = null;
    if (d.warm) { clearTimeout(d.warm); d.warm = null; }
    d.hover.cancel();
    d.live.cancel();
    if (d.gesture) {
      try { d.layer.releasePointerCapture(d.gesture.pointerId); } catch (err) { /* ignore */ }
      d.gesture = null;
    }
    if (drag && drag.el === d.layer) { drag = null; root.classList.remove('is-panning'); }
    d.offs.forEach(function (off) { try { off(); } catch (err) { /* ignore */ } });
    D.remove(d.layer);
    D.remove(d.hint);
    root.classList.remove('is-eyedropping');
    if (UI.renderer && typeof UI.renderer.releaseSamples === 'function') UI.renderer.releaseSamples();
    if (cancelled && typeof d.opts.onCancel === 'function') {
      try { d.opts.onCancel(); } catch (err) { if (window.console) console.error('[ChimeraFX] eyedropper onCancel failed:', err); }
    }
    if (typeof d.opts.onEnd === 'function') {
      try { d.opts.onEnd(); } catch (err) { if (window.console) console.error('[ChimeraFX] eyedropper onEnd failed:', err); }
    }
    S.emit('eyedropper', { active: false, toolId: d.toolId, cancelled: !!cancelled });
  }

  /** Pointer -> { x, y } (css px in the stage) and { u, v } (0..1 across the image). */
  function eyePoint(e) {
    var rect = canvas.getBoundingClientRect(), r = imageRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    var u = r.w > 0 ? (x * dpr - r.x) / r.w : -1, v = r.h > 0 ? (y * dpr - r.y) / r.h : -1;
    return { x: x, y: y, u: u, v: v, inside: u >= 0 && u < 1 && v >= 0 && v < 1 };
  }
  function eyeSample(d, p) {
    var R = UI.renderer;
    if (!p.inside || !R || typeof R.sample !== 'function') return null;
    try {
      return R.sample({
        source: d.source, u: p.u, v: p.v, radius: d.radius, toolId: d.toolId,
        side: d.source === 'shown' ? V.sideAt(p.u) : undefined, snapshot: d.gesture ? d.gesture.snapshot : null
      });
    } catch (err) {
      if (window.console) console.error('[ChimeraFX] eyedropper sample failed:', err);
      return null;
    }
  }
  function paintRing(d, p, s) {
    if (!s || !p.inside) { d.ring.classList.remove('is-on'); return; }
    d.ring.style.transform = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px)';
    d.ring.style.borderColor = s.hex;
    d.hex.textContent = s.hex.toUpperCase();
    d.ring.classList.add('is-on');
  }
  function paintCount(d) {
    var n = d.opts.multi && d.gesture ? d.gesture.list.length : 0;
    d.count.textContent = n > 1 ? n + ' samples' : '';
  }
  /** Sends the gesture's sample (or samples) to opts.onSample; false when it has none. */
  function emitSample(d, final) {
    var g = d.gesture;
    if (!g) return false;
    var payload = d.opts.multi ? g.list.slice() : g.last;
    if (!payload || (d.opts.multi && !payload.length)) return false;
    if (typeof d.opts.onSample === 'function') {
      try { d.opts.onSample(payload, { final: !!final }); } catch (err) { if (window.console) console.error('[ChimeraFX] eyedropper onSample failed:', err); }
    }
    return true;
  }
  function eyeDown(d, e) {
    if (eye !== d) return;
    if (e.button === 2) { d.rightDown = true; e.preventDefault(); return; }
    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      // Panning still works: Space-drag or the middle button.
      e.preventDefault();
      try { d.layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      drag = { kind: 'pan', x: e.clientX, y: e.clientY, cx: cx, cy: cy, pointerId: e.pointerId, el: d.layer };
      root.classList.add('is-panning');
      return;
    }
    if (e.button !== 0 || d.gesture) return;
    e.preventDefault();
    var p = eyePoint(e);
    if (!p.inside) return;
    try { d.layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    var R = UI.renderer;
    d.gesture = {
      pointerId: e.pointerId, list: [], last: null, x: p.x, y: p.y, moved: false,
      snapshot: d.source === 'shown' && R && typeof R.snapshot === 'function' ? R.snapshot() : null
    };
    var s = eyeSample(d, p);
    if (s) { d.gesture.last = s; d.gesture.list.push(s); }
    paintRing(d, p, s);
    paintCount(d);
  }
  function eyeMove(d, e) {
    if (eye !== d) return;
    if (drag && drag.kind === 'pan' && drag.el === d.layer) { onPointerMove(e); return; }
    var p = eyePoint(e), g = d.gesture;
    if (!g) { d.hover(p); return; }
    if (e.pointerId !== g.pointerId) return;
    var dx = p.x - g.x, dy = p.y - g.y, far = dx * dx + dy * dy >= EYE_STEP * EYE_STEP;
    if (!g.moved && !far) return;
    g.moved = true;
    var s = eyeSample(d, p);
    paintRing(d, p, s);
    if (!s) return;
    g.last = s;
    if (!d.opts.multi) { g.x = p.x; g.y = p.y; }
    else if (far && g.list.length < EYE_MAX) { g.list.push(s); g.x = p.x; g.y = p.y; paintCount(d); }
    d.live();
  }
  function eyeUp(d, e, cancelled) {
    if (eye !== d) return;
    if (drag && drag.kind === 'pan' && drag.el === d.layer) { onPointerUp(e); return; }
    if (d.rightDown && e.button === 2) { d.rightDown = false; endEyedropper(d, true); return; }
    var g = d.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    try { d.layer.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (cancelled) { endEyedropper(d, true); return; }
    d.live.cancel();
    var delivered = emitSample(d, true);
    if (eye !== d) return;
    d.gesture = null;
    paintCount(d);
    // One-shot; Alt keeps the eyedropper for another pick, a spot with nothing to sample keeps it too.
    if (delivered && !e.altKey) endEyedropper(d, false);
  }

  // ---------------------------------------------------------------------------
  // Public helpers
  // ---------------------------------------------------------------------------
  /** Shows a centered loading message (text) with optional progress 0..1; null hides it. */
  V.setLoading = function (text, progress) {
    if (!loadingEl) return;
    if (text === null || text === undefined) { loadingEl.classList.remove('is-on'); return; }
    loadingEl.classList.add('is-on');
    loadingText.textContent = text;
    var p = typeof progress === 'number' ? D.clamp(progress, 0, 1) : null;
    loadingBar.parentNode.style.visibility = p === null ? 'hidden' : '';
    loadingBar.style.transform = 'scaleX(' + (p === null ? 0 : p) + ')';
  };

  V.element = function () { return root; };

  V.init = function (container) {
    root = container;
    root.classList.add('viewer');
    canvas = h('canvas', { class: 'viewer-canvas', tabindex: '-1', 'aria-label': 'Image preview' });
    ctx = canvas.getContext('2d');
    divider = h('div', { class: 'split-divider', role: 'slider', tabindex: '0', 'aria-label': 'Before/after divider', 'aria-valuemin': '0', 'aria-valuemax': '100' },
      h('span', { class: 'split-line' }), h('span', { class: 'split-knob' }, D.icon('chevronLeft', 12), D.icon('chevronRight', 12)));
    labelBefore = h('span', { class: 'split-label' }, 'Before');
    labelAfter = h('span', { class: 'split-label' }, 'After');
    holdBadge = h('div', { class: 'hold-badge' }, 'Before');
    holdBadge.style.display = 'none';
    handlesEl = h('div', { class: 'pt-handles' });
    overlay = h('div', { class: 'viewer-overlay' }, labelBefore, labelAfter, divider, handlesEl, holdBadge);
    hudSize = h('span', { class: 'hud-size' });
    hudTime = h('span', { class: 'hud-time' });
    hud = h('div', { class: 'viewer-hud' }, hudSize, h('span', { class: 'hud-sep' }), hudTime);
    creditEl = h('div', { class: 'viewer-credit' });
    creditEl.style.display = 'none';
    loadingText = h('div', { class: 'loading-text' }, 'Loading…');
    loadingBar = h('div', { class: 'loading-bar-fill' });
    loadingEl = h('div', { class: 'viewer-loading is-on' },
      h('div', { class: 'loading-card' }, h('span', { class: 'loading-spinner' }, D.icon('spinner', 22)), loadingText,
        h('div', { class: 'loading-bar' }, loadingBar)));
    stage = h('div', { class: 'viewer-stage' }, canvas, overlay);
    root.appendChild(stage);
    root.appendChild(hud);
    root.appendChild(creditEl);
    root.appendChild(loadingEl);

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('auxclick', function (e) { if (e.button === 1) e.preventDefault(); });
    stage.addEventListener('gesturestart', onGestureStart);
    stage.addEventListener('gesturechange', onGestureChange);
    divider.addEventListener('pointerdown', onDividerDown);
    divider.addEventListener('pointermove', onDividerMove);
    divider.addEventListener('pointerup', onDividerUp);
    divider.addEventListener('pointercancel', onDividerUp);
    divider.addEventListener('keydown', onDividerKey);
    root.addEventListener('pointerenter', function () { hovering = true; });
    root.addEventListener('pointerleave', function () { hovering = false; });
    root.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); }); // no autoscroll
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', function () { if (spaceDown) { spaceDown = false; updateOverlay(); } });

    if (window.ResizeObserver) new ResizeObserver(function () { resize(); }).observe(stage);
    window.addEventListener('resize', resize);
    resize();

    S.on('image', onImage);
    S.on('frame', onFrame);
    S.on('view', function () { requestDraw(); });
    S.on('zoomRequest', onZoomRequest);
    S.on('select', rebuildHandles);
    S.on('look', function (e) {
      if (!e) return;
      if (e.kind === 'replace' || e.kind === 'structure' || e.kind === 'toggle') { rebuildHandles(); return; }
      if (e.kind === 'params' && e.toolId === S.selectedId) {
        if (e.source === 'viewer') positionHandles(); else rebuildHandles();
      }
    });
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/50-widgets.js ---- */
/*
 * ChimeraFX Studio — widgets (UI.widgets).
 *
 * Generic controls that the controls panel builds from tool param specs:
 *   slider · toggle · choice · colorSwatch · colorWheel · curveEditor ·
 *   pointField · lutField · textField   (+ numberField, gradients helpers)
 *
 * Contract (docs/UI.md → "Module contracts"):
 *   - every factory returns { el, setValue(v), destroy() } (extras are listed in
 *     the API block at the end of this file);
 *   - value widgets call onInput(value, { final }) while the user interacts;
 *     final === true exactly once at the end of each gesture (pointer release,
 *     key release, Enter / blur in a field, reset, popover close). Use the
 *     non-final calls for live preview and the final one to commit an undo step;
 *   - toggle and choice call onChange(value) (one call per user change);
 *   - setValue(v) never calls back; destroy() removes every listener (including
 *     document-level ones) and detaches el.
 *
 * Only standard DOM APIs are used here (no dependency on UI.dom). Styles ship in
 * ui/widgets.css and are ALSO injected as <style id="gx-widgets-css"> on the first
 * factory call (nothing touches the DOM at load time) unless that stylesheet is
 * already applied, so the widgets render correctly in every host (the build only
 * copies ui/styles.css). All classes are prefixed gx-.
 */
(function (UI, LS) {
  'use strict';
  UI = UI || (window.ChimeraFXUI = window.ChimeraFXUI || {});

  var doc = window.document;
  var MINUS = '−';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var TAU = Math.PI * 2;
  var hasOwn = Object.prototype.hasOwnProperty;
  var seq = 0;
  function noop() {}

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  function engine() { return LS || window.ChimeraFX || null; }
  function uid(prefix) { seq += 1; return 'gx-' + prefix + '-' + seq; }
  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function round4(x) { return Math.round(x * 10000) / 10000; }
  function wrap360(d) { d = d % 360; return d < 0 ? d + 360 : d; }
  function pixelRatio() { var r = window.devicePixelRatio || 1; return r < 1 ? 1 : (r > 3 ? 3 : r); }
  function raf(fn) { return window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16); }
  function focusQuiet(node) {
    try { node.focus({ preventScroll: true }); } catch (e) { try { node.focus(); } catch (e2) { /* ignore */ } }
  }

  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!hasOwn.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = String(v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (children !== undefined && children !== null) appendAll(node, children);
    return node;
  }
  function appendAll(node, kids) {
    if (!Array.isArray(kids)) kids = [kids];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    }
  }
  function detach(node) { if (node && node.parentNode) node.parentNode.removeChild(node); }
  function svgEl(tag, attrs) {
    var n = doc.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) if (hasOwn.call(attrs, k)) n.setAttribute(k, String(attrs[k]));
    return n;
  }

  // Icons: 24-unit grid, 1.5px non-scaling stroke (same style as the app icon set).
  var ICONS = {
    close: 'M7 7l10 10M17 7L7 17',
    eyedropper: 'M13.6 8.1l-7.9 7.9-.95 3.25 3.25-.95 7.9-7.9M12 6.5l5.5 5.5M14.2 8.7l3.45-3.45a1.95 1.95 0 0 1 2.75 2.75L16.95 11.45',
    screen: 'M4.75 5.25h14.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4.75a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM9 19.75h6M12 16.25v3.5M12 8.25v4.5M9.75 10.5h4.5',
    chevronDown: 'M7.5 10l4.5 4.5 4.5-4.5',
    reset: 'M5.42 14.89A7 7 0 1 0 7.05 7.55M7.05 3.8v3.75h3.75',
    folder: 'M3.75 6.9a1.65 1.65 0 0 1 1.65-1.65h3.9l2.25 2.4h7.05a1.65 1.65 0 0 1 1.65 1.65v8.4a1.65 1.65 0 0 1-1.65 1.65H5.4a1.65 1.65 0 0 1-1.65-1.65z'
  };
  function icon(name, size) {
    size = size || 16;
    var svg = svgEl('svg', {
      viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'gx-icon'
    });
    svg.appendChild(svgEl('path', { d: ICONS[name] || '', 'vector-effect': 'non-scaling-stroke' }));
    return svg;
  }

  /** Listener bag: every widget registers through one so destroy() can undo it all. */
  function Bag() { this.offs = []; }
  Bag.prototype.on = function (target, type, fn, capture) {
    capture = !!capture;
    target.addEventListener(type, fn, capture);
    this.offs.push(function () { target.removeEventListener(type, fn, capture); });
    return fn;
  };
  Bag.prototype.add = function (off) { this.offs.push(off); };
  Bag.prototype.clear = function () {
    var offs = this.offs;
    this.offs = [];
    for (var i = offs.length - 1; i >= 0; i--) { try { offs[i](); } catch (e) { /* ignore */ } }
  };

  /**
   * Pointer drag with pointer capture. h.start(e) -> false to ignore the press;
   * h.move(e); h.end(e|null, cancelled). Primary button / touch / pen only.
   */
  function pointerDrag(target, bag, h) {
    var active = null;
    function finish(e, cancelled) {
      var id = active;
      active = null;
      try { if (target.hasPointerCapture && target.hasPointerCapture(id)) target.releasePointerCapture(id); } catch (err) { /* ignore */ }
      if (h.end) h.end(e, cancelled);
    }
    bag.on(target, 'pointerdown', function (e) {
      if (active !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (h.start(e) === false) return;
      active = e.pointerId;
      try { target.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    bag.on(target, 'pointermove', function (e) { if (active !== null && e.pointerId === active && h.move) h.move(e); });
    bag.on(target, 'pointerup', function (e) { if (active !== null && e.pointerId === active) finish(e, false); });
    bag.on(target, 'pointercancel', function (e) { if (active !== null && e.pointerId === active) finish(e, true); });
    bag.on(target, 'lostpointercapture', function (e) { if (active !== null && e.pointerId === active) finish(e, false); });
    return {
      active: function () { return active !== null; },
      cancel: function () { if (active !== null) finish(null, true); }
    };
  }

  /** Calls cb when target's box changes size (ResizeObserver, or window resize + polling fallback). */
  function observeSize(target, cb) {
    if (typeof window.ResizeObserver === 'function') {
      var ro = new window.ResizeObserver(function () { cb(); });
      ro.observe(target);
      return function () { ro.disconnect(); };
    }
    var stopped = false, tries = 0;
    var onResize = function () { cb(); };
    window.addEventListener('resize', onResize);
    (function poll() {
      if (stopped) return;
      if (target.clientWidth > 0) cb();
      else if (tries++ < 240) raf(poll);
    })();
    return function () { stopped = true; window.removeEventListener('resize', onResize); };
  }

  function setDisabled(root, d) {
    d = !!d;
    root.classList.toggle('gx-disabled', d);
    root.setAttribute('aria-disabled', d ? 'true' : 'false');
    if ('inert' in root) root.inert = d;
  }

  // ---------------------------------------------------------------------------
  // Number formatting / parsing
  // ---------------------------------------------------------------------------
  /** Number of decimals needed to show multiples of `step` exactly (0..6). */
  function decimalsOf(step) {
    if (!(step > 0)) return 2;
    for (var d = 0; d < 6; d++) {
      var m = step * Math.pow(10, d);
      if (Math.abs(m - Math.round(m)) < 1e-7 * Math.max(1, m)) return d;
    }
    return 6;
  }
  function niceStep(range) { return Math.pow(10, Math.floor(Math.log(Math.max(1e-9, range) / 100) / Math.LN10)); }
  /** Fixed decimals, typographic minus, optional + for positives, never "-0". */
  function fmt(v, dec, plus) {
    if (!isNum(v)) return '';
    var s = v.toFixed(dec);
    if (+s === 0) return (0).toFixed(dec);
    if (s.charAt(0) === '-') return MINUS + s.slice(1);
    return plus ? '+' + s : s;
  }
  /** Lenient parse: "−1.5", "+2", "50 %", "0,25", "1e-3". NaN when nothing numeric leads. */
  function parseNum(str) {
    if (typeof str === 'number') return str;
    var s = String(str === undefined || str === null ? '' : str).trim().replace(/[−‒–]/g, '-').replace(/\s+/g, '');
    if (s.indexOf(',') >= 0 && s.indexOf('.') < 0) s = s.replace(',', '.');
    var m = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(s);
    return m ? parseFloat(m[0]) : NaN;
  }
  function unitText(u) {
    if (!u) return '';
    if (u === 'x') return '×';
    if (u === 'deg') return '°';
    return String(u);
  }
  function isWordUnit(u) { return /[a-z]{2,}/i.test(u); }

  // ---------------------------------------------------------------------------
  // Color helpers (display-space hex / HSV)
  // ---------------------------------------------------------------------------
  function normHex(v) {
    var s = String(v === undefined || v === null ? '' : v).trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    return /^[0-9a-f]{6}$/i.test(s) ? '#' + s.toLowerCase() : null;
  }
  function hsvInto(h, s, v, out) {
    h = wrap360(h) / 60;
    var i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    switch (i % 6) {
      case 0: out[0] = v; out[1] = t; out[2] = p; break;
      case 1: out[0] = q; out[1] = v; out[2] = p; break;
      case 2: out[0] = p; out[1] = v; out[2] = t; break;
      case 3: out[0] = p; out[1] = q; out[2] = v; break;
      case 4: out[0] = t; out[1] = p; out[2] = v; break;
      default: out[0] = v; out[1] = p; out[2] = q;
    }
    return out;
  }
  function hexToHsv(hex) {
    var n = parseInt(hex.slice(1), 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
    if (d > 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, max > 0 ? d / max : 0, max];
  }
  function to255(x) { return Math.round(clamp(x, 0, 1) * 255); }
  function rgbHex(r, g, b) { return '#' + ((1 << 24) | (to255(r) << 16) | (to255(g) << 8) | to255(b)).toString(16).slice(1); }
  function hsvToHex(h, s, v) { var c = hsvInto(h, s, v, [0, 0, 0]); return rgbHex(c[0], c[1], c[2]); }
  function cssRgb(c) { return 'rgb(' + to255(c[0]) + ',' + to255(c[1]) + ',' + to255(c[2]) + ')'; }

  /** CSS gradient over a range of HSV hues (for hue sliders), e.g. hueGradient(0, 360). */
  function hueGradient(from, to) {
    from = isNum(from) ? from : 0;
    to = isNum(to) ? to : 360;
    var n = Math.max(2, Math.ceil(Math.abs(to - from) / 30) + 1), stops = [], c = [0, 0, 0];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1);
      stops.push(cssRgb(hsvInto(from + (to - from) * t, 0.85, 0.95, c)) + ' ' + (t * 100).toFixed(1) + '%');
    }
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  var GRADIENTS = {
    hue: hueGradient,
    temperature: 'linear-gradient(90deg, #4b84f0 0%, #b9c7dc 50%, #f3a24c 100%)',
    tint: 'linear-gradient(90deg, #4cbf6a 0%, #c9cdc9 50%, #d25ec4 100%)',
    saturation: 'linear-gradient(90deg, #808080 0%, #d8564a 100%)',
    luminance: 'linear-gradient(90deg, #000 0%, #fff 100%)'
  };

  // ---------------------------------------------------------------------------
  // Styles
  // ---------------------------------------------------------------------------
  var stylesDone = false;
  /** Injects the widget CSS once, unless ui/widgets.css is already applied. */
  function ensureStyles() {
    if (stylesDone || !doc) return;
    stylesDone = true;
    if (doc.getElementById('gx-widgets-css')) return;
    try {
      var marker = window.getComputedStyle(doc.documentElement).getPropertyValue('--gx-widgets-css');
      if (marker && String(marker).trim()) return;
    } catch (e) { /* ignore */ }
    var st = doc.createElement('style');
    st.id = 'gx-widgets-css';
    st.textContent = CSS;
    var head = doc.head || doc.getElementsByTagName('head')[0] || doc.documentElement;
    // Prepended so the app's own stylesheets win on equal specificity.
    head.insertBefore(st, head.firstChild);
  }

  // ---------------------------------------------------------------------------
  // numberField — compact editable number (also used inside slider / wheel / point)
  //   { value, min, max, step, scale, decimals, plus, unit, wrap, ariaLabel, scrub, onChange(v, { final }) }
  //   scale: display multiplier (100 for percent). wrap: modulus (360 for angles).
  //   scrub: optional element that scrubs the value when dragged horizontally.
  // ---------------------------------------------------------------------------
  function numberField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var min = isNum(o.min) ? o.min : -Infinity, max = isNum(o.max) ? o.max : Infinity;
    var step = o.step > 0 ? o.step : 0.01;
    var sdec = decimalsOf(step);
    var scale = isNum(o.scale) && o.scale !== 0 ? o.scale : 1;
    var dec = isNum(o.decimals) ? o.decimals : Math.min(4, decimalsOf(step * scale));
    var plus = !!o.plus;
    var mod = isNum(o.wrap) && o.wrap > 0 ? o.wrap : 0;
    var onChange = typeof o.onChange === 'function' ? o.onChange : noop;
    var unit = unitText(o.unit);
    var value = normalize(isNum(o.value) ? o.value : (isFinite(min) ? min : 0));
    var editing = false, keyPending = false, scrubPending = false, selectOnUp = false, invalidTimer = 0;

    var input = el('input', {
      class: 'gx-num', type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
      autocorrect: 'off', autocapitalize: 'off', 'aria-label': o.ariaLabel || null
    });
    var unitEl = unit ? el('span', { class: 'gx-unit' + (isWordUnit(unit) ? ' is-word' : ''), text: unit, 'aria-hidden': 'true' }) : null;
    var root = el('span', { class: 'gx-numwrap' }, [input, unitEl]);

    function normalize(v) {
      if (mod) v = ((v % mod) + mod) % mod;
      v = Math.round(v / step) * step;
      if (mod && v >= mod) v -= mod;
      v = clamp(v, min, max);
      return +v.toFixed(sdec);
    }
    function textOf(v) { return fmt(v * scale, dec, plus); }
    function show() { input.value = textOf(value); }
    function fitWidth() {
      var a = textOf(isFinite(min) ? min : -999), b = textOf(isFinite(max) ? max : 9999);
      var chars = Math.max(a.length, b.length, 2);
      input.style.width = 'calc(' + chars + 'ch + 8px)';
    }
    function flashInvalid() {
      input.classList.add('is-invalid');
      clearTimeout(invalidTimer);
      invalidTimer = setTimeout(function () { input.classList.remove('is-invalid'); }, 900);
    }
    function commit() {
      var raw = parseNum(input.value);
      editing = false;
      if (!isFinite(raw)) { flashInvalid(); show(); return; }
      var v = normalize(raw / scale);
      var changed = v !== value;
      value = v;
      show();
      if (changed) onChange(value, { final: true });
    }
    function nudge(dir, big) {
      if (editing) commit();
      var v = normalize(value + dir * step * (big ? 10 : 1));
      if (v !== value) { value = v; show(); keyPending = true; onChange(value, { final: false }); }
      input.select();
    }

    bag.on(input, 'focus', function () { editing = false; show(); input.select(); });
    bag.on(input, 'input', function () { editing = true; input.classList.remove('is-invalid'); });
    bag.on(input, 'blur', function () {
      if (editing) commit();
      if (keyPending) { keyPending = false; onChange(value, { final: true }); }
    });
    bag.on(input, 'keydown', function (e) {
      var k = e.key;
      if (k === 'Enter') { e.preventDefault(); commit(); if (keyPending) { keyPending = false; onChange(value, { final: true }); } input.select(); }
      else if (k === 'Escape') { e.preventDefault(); if (editing) { editing = false; show(); input.select(); } else input.blur(); }
      else if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); nudge(k === 'ArrowUp' ? 1 : -1, e.shiftKey); }
      else if (k === 'Tab') return;
      // Keep plain typing away from global shortcuts (Delete, E, \ ...).
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });
    bag.on(input, 'keyup', function (e) {
      if (keyPending && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { keyPending = false; onChange(value, { final: true }); }
    });
    // Select-all on click-to-focus without the mouseup undoing the selection.
    bag.on(input, 'pointerdown', function () { if (doc.activeElement !== input) selectOnUp = true; });
    bag.on(input, 'mouseup', function (e) { if (selectOnUp) { selectOnUp = false; e.preventDefault(); input.select(); } });

    if (o.scrub && o.scrub.nodeType === 1) {
      var sd = null, scrubEl = o.scrub;
      scrubEl.classList.add('gx-scrub');
      if (!scrubEl.title) scrubEl.title = 'Drag to adjust (Shift = fine)';
      pointerDrag(scrubEl, bag, {
        start: function (e) {
          if (editing) commit();
          e.preventDefault();
          sd = { x: e.clientX, v: value, fine: !!e.shiftKey };
          return true;
        },
        move: function (e) {
          if (!sd) return;
          var fine = !!e.shiftKey;
          if (fine !== sd.fine) { sd.x = e.clientX; sd.v = value; sd.fine = fine; }
          var span = (isFinite(min) && isFinite(max)) ? (max - min) : step * 250;
          var perPx = Math.max(step * 0.5, span / 250) * (fine ? 0.1 : 1);
          var v = normalize(sd.v + (e.clientX - sd.x) * perPx);
          if (v !== value) { value = v; show(); scrubPending = true; onChange(value, { final: false }); }
        },
        end: function () {
          sd = null;
          if (scrubPending) { scrubPending = false; onChange(value, { final: true }); }
        }
      });
    }

    fitWidth();
    show();
    return {
      el: root,
      input: input,
      setValue: function (v) {
        if (!isNum(v)) return;
        value = normalize(v);
        if (!(editing && doc.activeElement === input)) show();
      },
      getValue: function () { return value; },
      /** Formatted value with unit, e.g. "+1.25 stops", "35°" (for aria-valuetext). */
      text: function (v) { return textOf(normalize(v === undefined ? value : v)) + (unit ? (isWordUnit(unit) ? ' ' : '') + unit : ''); },
      setMuted: function (m) { root.classList.toggle('is-muted', !!m); },
      destroy: function () { clearTimeout(invalidTimer); bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // slider({ label, min, max, step, value, defaultValue, unit, display, hint, gradient,
  //          compact, accessory, onInput(v, { final }) })
  //   accessory: element(s) shown between the label and the value (e.g. a hue chip + an
  //   eyedropper button); setGradient(css) changes the track's gradient.
  // ---------------------------------------------------------------------------
  function slider(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var min = isNum(o.min) ? o.min : 0, max = isNum(o.max) ? o.max : 1;
    if (max < min) { var tmp = min; min = max; max = tmp; }
    var range = (max - min) || 1;
    var step = o.step > 0 ? o.step : niceStep(range);
    var sdec = decimalsOf(step);
    var pct = o.display === 'percent';
    var hasDef = isNum(o.defaultValue);
    var def = hasDef ? clamp(o.defaultValue, min, max) : null;
    var origin = (min < 0 && max > 0) ? 0 : min;
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = quant(isNum(o.value) ? o.value : (hasDef ? def : min));
    var pending = false, keyPending = false, drag = null, destroyed = false;
    var id = uid('sl');

    function quant(v) { v = clamp(Math.round(v / step) * step, min, max); return +v.toFixed(sdec); }

    var acc = o.accessory && !o.compact ? el('span', { class: 'gx-acc' }, o.accessory) : null;
    var root = el('div', { class: 'gx-w gx-slider' + (o.compact ? ' gx-compact' : '') + (o.gradient ? ' gx-has-gradient' : '') + (acc ? ' gx-has-acc' : '') });
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '' });
    var tip = [];
    if (o.hint) tip.push(o.hint);
    if (hasDef) tip.push('Double-click to reset');
    if (tip.length) label.title = tip.join('\n');
    var field = numberField({
      value: value, min: min, max: max, step: step, scale: pct ? 100 : 1, unit: pct ? '%' : o.unit,
      plus: min < 0 || o.unit === 'stops', ariaLabel: (o.label || 'Value') + (pct ? ' (percent)' : ''),
      onChange: function (v, info) { change(v, info.final); }
    });
    var rail = el('div', { class: 'gx-rail' });
    if (o.gradient) rail.style.background = String(o.gradient);
    var fill = el('div', { class: 'gx-fill' });
    var tick = el('div', { class: 'gx-tick' });
    var thumb = el('div', { class: 'gx-thumb' });
    var inner = el('div', { class: 'gx-track-inner' }, [fill, tick, thumb]);
    var track = el('div', {
      class: 'gx-track', role: 'slider', tabindex: '0', 'aria-valuemin': String(min), 'aria-valuemax': String(max),
      'aria-orientation': 'horizontal'
    }, [rail, inner]);
    if (o.label) track.setAttribute('aria-labelledby', id + '-label'); else track.setAttribute('aria-label', 'Value');
    if (o.hint) track.setAttribute('aria-description', String(o.hint));
    appendAll(root, [label, acc, field.el, track]);

    if (hasDef) {
      var td = (def - min) / range;
      if (td > 0.002 && td < 0.998) tick.style.left = (td * 100) + '%';
      else tick.style.display = 'none';
    } else tick.style.display = 'none';

    function paint() {
      var t = clamp((value - min) / range, 0, 1), to = clamp((origin - min) / range, 0, 1);
      thumb.style.left = (t * 100) + '%';
      fill.style.left = (Math.min(t, to) * 100) + '%';
      fill.style.width = (Math.abs(t - to) * 100) + '%';
      track.setAttribute('aria-valuenow', String(value));
      track.setAttribute('aria-valuetext', field.text(value));
      root.classList.toggle('gx-modified', hasDef && Math.abs(value - def) > step * 1e-3);
      field.setValue(value);
    }
    function emit(final) {
      pending = !final;
      onInput(value, { final: !!final });
    }
    /** The single entry point for user changes: quantize, repaint, call back. */
    function change(v, final) {
      if (!isNum(v)) return;
      var q = quant(v);
      if (q !== value) { value = q; paint(); emit(final); }
      else if (final && pending) emit(true);
    }

    var gesture = pointerDrag(track, bag, {
      start: function (e) {
        var r = inner.getBoundingClientRect();
        if (!(r.width > 0)) return false;
        if (doc.activeElement !== track) focusQuiet(track);
        var tr = thumb.getBoundingClientRect();
        var onThumb = e.clientX >= tr.left - 2 && e.clientX <= tr.right + 2;
        drag = { w: r.width, x0: e.clientX, v0: value, fine: !!e.shiftKey, raw: value };
        track.classList.add('is-dragging');
        root.classList.add('is-active');
        if (!onThumb && !e.shiftKey) {
          // Click-to-jump; the drag then continues absolutely from the pointer.
          var v = min + clamp((e.clientX - r.left) / r.width, 0, 1) * range;
          drag.v0 = drag.raw = v;
          change(v, false);
        }
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var fine = !!e.shiftKey;
        if (fine !== d.fine) { d.v0 = d.raw; d.x0 = e.clientX; d.fine = fine; } // re-anchor: no jump when toggling Shift
        var raw = d.v0 + (e.clientX - d.x0) * (range / d.w) * (fine ? 0.1 : 1);
        d.raw = clamp(raw, min, max);
        change(raw, false);
      },
      end: function () {
        drag = null;
        track.classList.remove('is-dragging');
        root.classList.remove('is-active');
        if (pending && !destroyed) emit(true);
      }
    });

    var NAV = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: 1, ArrowDown: 1, PageUp: 1, PageDown: 1, Home: 1, End: 1 };
    bag.on(track, 'keydown', function (e) {
      var k = e.key, big = e.shiftKey ? 10 : 1, nv;
      if (k === 'ArrowRight' || k === 'ArrowUp') nv = value + step * big;
      else if (k === 'ArrowLeft' || k === 'ArrowDown') nv = value - step * big;
      else if (k === 'PageUp') nv = value + Math.max(step, range / 10);
      else if (k === 'PageDown') nv = value - Math.max(step, range / 10);
      else if (k === 'Home') nv = min;
      else if (k === 'End') nv = max;
      else if (k === 'Delete' || k === 'Backspace') {
        // Reset instead of letting the app's "remove tool" shortcut fire while a value is focused.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reset();
        return;
      }
      else return;
      e.preventDefault();
      e.stopPropagation();
      keyPending = true;
      change(nv, false);
    });
    bag.on(track, 'keyup', function (e) {
      if (keyPending && NAV[e.key]) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(track, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });

    function reset() {
      if (!hasDef) return;
      change(def, true);
      thumb.classList.remove('gx-pulse');
      void thumb.offsetWidth; // restart the animation
      thumb.classList.add('gx-pulse');
    }
    bag.on(label, 'dblclick', function (e) { e.preventDefault(); reset(); });
    bag.on(thumb, 'animationend', function () { thumb.classList.remove('gx-pulse'); });

    paint();
    return {
      el: root,
      setValue: function (v) {
        if (drag || !isNum(v)) return;
        value = quant(v);
        paint();
      },
      getValue: function () { return value; },
      reset: reset,
      focus: function () { focusQuiet(track); },
      setGradient: function (css) {
        if (!o.gradient || !css) return; // only a slider made with a gradient has the gradient track
        rail.style.background = String(css);
      },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        field.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // toggle({ label, value, hint, onChange(bool) })
  // ---------------------------------------------------------------------------
  function changeCallback(o) {
    if (typeof o.onChange === 'function') return function (v) { o.onChange(v); };
    if (typeof o.onInput === 'function') return function (v) { o.onInput(v, { final: true }); };
    return noop;
  }

  function toggle(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onChange = changeCallback(o);
    var value = !!o.value;
    var id = uid('tg');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var btn = el('button', { type: 'button', class: 'gx-switch', role: 'switch', 'aria-checked': 'false' }, [el('span', { class: 'gx-switch-knob' })]);
    if (o.label) btn.setAttribute('aria-labelledby', id + '-label'); else btn.setAttribute('aria-label', 'Toggle');
    if (o.hint) btn.title = o.hint;
    var root = el('div', { class: 'gx-w gx-toggle' }, [label, btn]);

    function paint() {
      btn.setAttribute('aria-checked', value ? 'true' : 'false');
      root.classList.toggle('is-on', value);
    }
    function flip() { value = !value; paint(); onChange(value); }
    bag.on(btn, 'click', flip);
    bag.on(label, 'click', function () { flip(); focusQuiet(btn); });

    paint();
    return {
      el: root,
      setValue: function (v) { value = !!v; paint(); },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // choice({ label, options: [{ value, label }], value, hint, segmented?, onChange(v) })
  // Segmented control for <= 4 short options, otherwise a styled <select>.
  // ---------------------------------------------------------------------------
  function choice(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onChange = changeCallback(o);
    var opts = (o.options || []).map(function (op) {
      if (op !== null && typeof op === 'object') return { value: op.value, label: op.label !== undefined && op.label !== null ? String(op.label) : String(op.value), hint: op.hint };
      return { value: op, label: String(op) };
    });
    var value = o.value !== undefined ? o.value : (opts.length ? opts[0].value : null);
    var total = 0, longest = 0;
    opts.forEach(function (op) { total += op.label.length; longest = Math.max(longest, op.label.length); });
    var seg = o.segmented !== undefined ? !!o.segmented : (opts.length >= 2 && opts.length <= 4 && longest <= 11 && total <= 30);
    var id = uid('ch');
    var root = el('div', { class: 'gx-w gx-choice ' + (seg ? 'is-seg' : 'is-select') });
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    root.appendChild(label);
    var buttons = [], select = null;

    function indexOf(v) {
      var i;
      for (i = 0; i < opts.length; i++) if (opts[i].value === v) return i;
      for (i = 0; i < opts.length; i++) if (String(opts[i].value) === String(v)) return i;
      return -1;
    }
    function pick(i) {
      if (i < 0 || i >= opts.length) return;
      var v = opts[i].value;
      if (v === value) return;
      value = v;
      paint();
      onChange(v);
    }

    if (seg) {
      var group = el('div', { class: 'gx-seg', role: 'radiogroup' });
      if (o.label) group.setAttribute('aria-labelledby', id + '-label');
      opts.forEach(function (op, i) {
        var b = el('button', { type: 'button', class: 'gx-seg-btn', role: 'radio', 'aria-checked': 'false', tabindex: '-1', title: op.hint || op.label, text: op.label });
        bag.on(b, 'click', function () { pick(i); });
        buttons.push(b);
        group.appendChild(b);
      });
      bag.on(group, 'keydown', function (e) {
        var k = e.key, n = opts.length, i = Math.max(0, indexOf(value));
        if (k === 'ArrowRight' || k === 'ArrowDown') i = (i + 1) % n;
        else if (k === 'ArrowLeft' || k === 'ArrowUp') i = (i - 1 + n) % n;
        else if (k === 'Home') i = 0;
        else if (k === 'End') i = n - 1;
        else return;
        e.preventDefault();
        e.stopPropagation();
        pick(i);
        focusQuiet(buttons[i]);
      });
      root.appendChild(group);
    } else {
      select = el('select', { class: 'gx-select' });
      if (o.label) select.setAttribute('aria-labelledby', id + '-label');
      if (o.hint) select.title = o.hint;
      opts.forEach(function (op, i) { select.appendChild(el('option', { value: String(i), text: op.label })); });
      bag.on(select, 'change', function () { pick(+select.value); });
      bag.on(select, 'keydown', function (e) { if (!e.metaKey && !e.ctrlKey && e.key !== 'Tab') e.stopPropagation(); });
      root.appendChild(el('div', { class: 'gx-select-wrap' }, [select, icon('chevronDown', 14)]));
    }

    function paint() {
      var i = indexOf(value);
      if (seg) {
        for (var j = 0; j < buttons.length; j++) {
          var on = j === i;
          buttons[j].setAttribute('aria-checked', on ? 'true' : 'false');
          buttons[j].classList.toggle('is-on', on);
          buttons[j].tabIndex = (on || (i < 0 && j === 0)) ? 0 : -1;
        }
      } else if (select) {
        select.selectedIndex = i;
      }
    }

    paint();
    return {
      el: root,
      setValue: function (v) { value = v; paint(); },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // Colour picking: colorPopover · colorSwatch · dropper · colorChip · recent colours
  //
  // colorPopover is the picker colorSwatch opens (the controls also open it from a hue chip):
  // fixed in document.body, right-aligned to its anchor (flips above, clamps to the viewport,
  // scrolls when the window is short). One open at a time; it closes on an outside pointer-down,
  // Esc (focus returns to the anchor), Enter in the hex field, or when focus leaves it. Its
  // eyedropper button runs UI.viewer.startEyedropper (looked up at call time; hidden when there
  // is no viewer, e.g. the dev gallery); while that runs the popover stays open and opaque, its
  // content dimmed and the button lit (clicking it again stops the pick); a press anywhere else
  // on the popover only stops the pick and is swallowed, so nothing under it gets the click and
  // image pixels under it can't be picked. "Sample screen" uses
  // window.EyeDropper where it exists (Chromium; not in Photoshop's macOS WebView).
  // ---------------------------------------------------------------------------
  var openPopover = null;
  function closePopovers() { if (openPopover) openPopover.close(false); }

  function sizeCanvas(cv, cssW, cssH) {
    var r = pixelRatio();
    var W = Math.max(1, Math.round(cssW * r)), H = Math.max(1, Math.round(cssH * r));
    if (cv.width !== W) cv.width = W;
    if (cv.height !== H) cv.height = H;
    return cv.getContext('2d');
  }

  function hexToRgb255(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgb255Hex(c) { return rgbHex(c[0] / 255, c[1] / 255, c[2] / 255); }
  function angleDiff(a, b) { var d = wrap360(a - b); return d > 180 ? d - 360 : d; }
  /** The colour a hue chip shows: the hue at the amount's saturation (at least 15%), 80% without one. */
  function hueChipHex(hue, amount) {
    return hsvToHex(isNum(hue) ? hue : 0, isNum(amount) ? Math.max(0.15, clamp(amount, 0, 1)) : 0.8, 0.95);
  }
  /** { min, max, full } of a hue range [min, max] in degrees (default the whole circle). */
  function hueRangeOf(r) {
    var lo = Array.isArray(r) && isNum(r[0]) ? r[0] : 0, hi = Array.isArray(r) && isNum(r[1]) ? r[1] : 360;
    if (hi < lo) { var t = lo; lo = hi; hi = t; }
    if (hi - lo < 1) hi = lo + 1;
    if (hi - lo > 360) hi = lo + 360;
    return { min: lo, max: hi, full: hi - lo >= 360 };
  }
  /** Hue h into the range: unchanged inside, else a turn-equivalent inside, else the circularly nearer end. */
  function hueInto(h, R) {
    if (!isNum(h)) return R.min;
    for (var k = 0; k <= 2; k++) {
      if (h + 360 * k >= R.min && h + 360 * k <= R.max) return h + 360 * k;
      if (h - 360 * k >= R.min && h - 360 * k <= R.max) return h - 360 * k;
    }
    return Math.abs(angleDiff(h, R.min)) <= Math.abs(angleDiff(h, R.max)) ? R.min : R.max;
  }
  function hueValueOf(v) {
    if (isNum(v)) return { hue: v, amount: null };
    if (v && typeof v === 'object') return { hue: isNum(v.hue) ? v.hue : null, amount: isNum(v.amount) ? v.amount : null };
    return { hue: null, amount: null };
  }
  /** '#rrggbb' of a picked sample: a hex, a display triplet, a renderer sample, or (a drag) a list's last one. */
  function sampleHex(s) {
    if (Array.isArray(s) && s.length && typeof s[0] !== 'number') s = s[s.length - 1];
    if (typeof s === 'string') return normHex(s);
    if (Array.isArray(s)) return s.length >= 3 && isNum(s[0]) && isNum(s[1]) && isNum(s[2]) ? rgbHex(s[0], s[1], s[2]) : null;
    if (s && typeof s === 'object') return typeof s.hex === 'string' ? normHex(s.hex) : (s.display ? sampleHex(s.display) : null);
    return null;
  }
  function isSampleList(s) { return Array.isArray(s) && s.length > 0 && typeof s[0] !== 'number'; }
  /** { hue, amount } of a colour (LS.pick.hueAmountOf: amount = HSV saturation), null for greys. */
  function hueOfHex(hex) {
    var E = engine();
    return hex && E && E.pick && typeof E.pick.hueAmountOf === 'function' ? E.pick.hueAmountOf(hex) : null;
  }

  // --- recent colours ---------------------------------------------------------
  // The last RECENT_MAX committed colours, shared by every popover, newest first, kept in host
  // storage (UI.host.storage: localStorage in a browser, the plugin's store in Photoshop) and
  // loaded on first use. Without UI.host.storage (the dev gallery) they live in memory.
  var RECENT_KEY = 'chimerafx.recentColors', RECENT_MAX = 12;
  var recentStore = Object.create(null);
  function recentEntry(key) {
    return recentStore[key] || (recentStore[key] = { list: [], state: 'idle', promise: null, failed: false, subs: [] });
  }
  function hostStorage() {
    var H = UI.host, st = H && H.storage;
    return st && typeof st.get === 'function' && typeof st.set === 'function' ? st : null;
  }
  function recentClean(list) {
    var out = [];
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length && out.length < RECENT_MAX; i++) {
        var hx = normHex(list[i]);
        if (hx && out.indexOf(hx) < 0) out.push(hx);
      }
    }
    return out;
  }
  function recentNotify(r) {
    r.subs.slice().forEach(function (fn) { try { fn(r.list.slice()); } catch (e) { /* ignore */ } });
  }
  function recentSave(key) {
    var r = recentEntry(key), st = hostStorage();
    if (!st || r.failed) return; // never overwrite a list that could not be read
    try { Promise.resolve(st.set(key, r.list.slice())).then(null, noop); } catch (e) { /* ignore */ }
  }
  /** Loads the list once (later calls reuse it). Resolves with a copy of the list. */
  function recentLoad(key) {
    key = key || RECENT_KEY;
    var r = recentEntry(key);
    if (r.state === 'ready') return Promise.resolve(r.list.slice());
    if (r.promise) return r.promise;
    var st = hostStorage();
    if (!st) { r.state = 'ready'; return Promise.resolve(r.list.slice()); }
    r.state = 'loading';
    r.promise = new Promise(function (resolve) { resolve(st.get(key)); }).then(function (v) { return { v: v }; }, function () { return null; }).then(function (res) {
      var pushed = r.list; // colours committed while it loaded come first
      r.failed = !res;
      r.list = recentClean(pushed.concat(recentClean(res && res.v)));
      r.state = 'ready';
      r.promise = null;
      if (pushed.length) recentSave(key);
      recentNotify(r);
      return r.list.slice();
    });
    return r.promise;
  }
  /** Puts `hex` first (once; at most RECENT_MAX kept) and stores the list. Returns a copy of it. */
  function recentPush(key, hex) {
    key = key || RECENT_KEY;
    var r = recentEntry(key), hx = normHex(hex);
    if (!hx) return r.list.slice();
    var next = [hx].concat(r.list.filter(function (c) { return c !== hx; })).slice(0, RECENT_MAX);
    if (next.length === r.list.length && next.every(function (c, i) { return c === r.list[i]; })) return r.list.slice();
    r.list = next;
    if (r.state === 'ready') recentSave(key);
    else if (r.state === 'idle') recentLoad(key); // merges with what is stored, then saves
    recentNotify(r);
    return r.list.slice();
  }
  function recentSubscribe(key, fn) {
    var r = recentEntry(key);
    r.subs.push(fn);
    return function () { var i = r.subs.indexOf(fn); if (i >= 0) r.subs.splice(i, 1); };
  }
  function recentKeyOf(v) { return v === false || v === null ? null : (typeof v === 'string' && v ? v : RECENT_KEY); }

  // --- eyedropper plumbing ----------------------------------------------------
  function viewerApi() {
    var V = UI.viewer;
    return V && typeof V.startEyedropper === 'function' ? V : null;
  }
  /**
   * Starts the viewer's eyedropper with the caller's options (an `eyedropper` option: { title,
   * label, from, toolId, multi, radius, onSample, onCancel, onEnd }) plus the widget's hooks:
   * take(sample, info) receives every sample, ended() runs when it ends. Returns the session or null.
   */
  function startEyedrop(eo, take, ended) {
    var V = viewerApi();
    if (!V) return null;
    eo = eo && typeof eo === 'object' ? eo : {};
    var opts = {};
    for (var k in eo) if (hasOwn.call(eo, k)) opts[k] = eo[k];
    opts.onSample = function (s, info) { take(s, info || { final: true }); };
    opts.onCancel = function () { if (typeof eo.onCancel === 'function') eo.onCancel(); };
    opts.onEnd = function () { if (ended) ended(); if (typeof eo.onEnd === 'function') eo.onEnd(); };
    var sess = V.startEyedropper(opts);
    return sess && (typeof sess.active !== 'function' || sess.active()) ? sess : null;
  }

  // ---------------------------------------------------------------------------
  // dropper({ title, text, onClick }) — an eyedropper button; setActive(on) while its pick runs.
  // With `text` it is a small labelled button ("Pick"), else a 20 px icon button.
  // ---------------------------------------------------------------------------
  function dropper(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var title = o.title || 'Pick a color from the image';
    var btn = el('button', {
      type: 'button', class: 'gx-dropper' + (o.text ? ' has-text' : ''), title: title,
      'aria-label': o.text ? null : title, 'aria-pressed': 'false'
    }, [icon('eyedropper', 14), o.text ? el('span', { class: 'gx-dropper-text', text: o.text }) : null]);
    bag.on(btn, 'click', function (e) { if (typeof o.onClick === 'function') o.onClick(e); });
    function setActive(on) {
      on = !!on;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    return {
      el: btn,
      setValue: setActive,
      setActive: setActive,
      isActive: function () { return btn.classList.contains('is-active'); },
      setDisabled: function (d) { btn.disabled = !!d; },
      destroy: function () { bag.clear(); detach(btn); }
    };
  }

  // ---------------------------------------------------------------------------
  // colorChip({ value: '#rrggbb', title, onClick(el) }) — a small swatch button (e.g. the colour
  // of a hue param) that opens something, usually a colorPopover anchored on it.
  // ---------------------------------------------------------------------------
  function colorChip(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var value = normHex(o.value) || '#808080';
    var btn = el('button', { type: 'button', class: 'gx-chipbtn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    function paint() {
      var t = (o.title || 'Color') + ' (' + value.toUpperCase() + ')';
      btn.style.background = value;
      btn.title = t;
      btn.setAttribute('aria-label', t);
    }
    bag.on(btn, 'click', function () { if (typeof o.onClick === 'function') o.onClick(btn); });
    paint();
    return {
      el: btn,
      setValue: function (v) { var hx = normHex(v); if (hx && hx !== value) { value = hx; paint(); } },
      getValue: function () { return value; },
      setExpanded: function (on) { btn.setAttribute('aria-expanded', on ? 'true' : 'false'); },
      setDisabled: function (d) { btn.disabled = !!d; },
      destroy: function () { bag.clear(); detach(btn); }
    };
  }

  // ---------------------------------------------------------------------------
  // colorPopover({ anchor, value, title, mode: 'color' | 'hue', hueRange: [min, max], amount,
  //                defaultValue, eyedropper, recentKey, onInput(v, { final }), onClose })
  //   -> { el, sync(v), getValue(), close(returnFocus), isOpen() }
  //  color mode: value '#rrggbb'; saturation/brightness square, hue strip, old/new chip, hex,
  //              R G B (0–255) and H S B fields, a default swatch, recent colours.
  //  hue mode:   value hue° or { hue, amount }; a hue strip over hueRange only, an amount strip
  //              when there is an amount (a number in `amount` or value.amount), H (and A) fields;
  //              onInput gets { hue, amount } (amount null without one). Recent colours set the
  //              hue (and amount) of the colour; greys have none.
  //  eyedropper: false hides the button; an object is passed to UI.viewer.startEyedropper
  //              ({ title, label, from, toolId, multi, onSample, onCancel }); with onSample the
  //              caller applies picks (e.g. through LS.pick.resolvePick) and syncs the popover,
  //              without it a picked colour becomes the value.
  //  recentKey:  host-storage key of the recent colours ('chimerafx.recentColors'); false: none.
  // ---------------------------------------------------------------------------
  function colorPopover(o) {
    ensureStyles();
    o = o || {};
    closePopovers();
    var bag = new Bag();
    var anchor = o.anchor && o.anchor.nodeType === 1 ? o.anchor : null;
    var hueMode = o.mode === 'hue';
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var onClose = typeof o.onClose === 'function' ? o.onClose : noop;
    var title = o.title ? String(o.title) : (hueMode ? 'Hue' : 'Color');
    var recentKey = recentKeyOf(o.recentKey);
    var eo = o.eyedropper === false || o.eyedropper === null ? false : (o.eyedropper && typeof o.eyedropper === 'object' ? o.eyedropper : {});
    var R = hueRangeOf(o.hueRange);
    var pending = false, closed = false, dropping = null, screening = false, hexEditing = false, keyPending = false;
    var fields = [], drawnHue = null, unsubscribe = null;

    // State. Color mode: hex + h/s/v (h is kept while the colour is grey). Hue mode: h (inside R) + amt.
    var hex = '#808080', h = 0, s = 0, v = 0, amt = null, hasAmt = false, def = null;
    if (hueMode) {
      var hv = hueValueOf(o.value);
      hasAmt = isNum(o.amount) || isNum(hv.amount);
      h = Math.round(hueInto(isNum(hv.hue) ? hv.hue : R.min, R));
      amt = hasAmt ? Math.round(clamp(isNum(hv.amount) ? hv.amount : o.amount, 0, 1) * 100) / 100 : null;
      var dv = hueValueOf(o.defaultValue);
      if (isNum(dv.hue)) def = { hue: Math.round(hueInto(dv.hue, R)), amount: hasAmt && isNum(dv.amount) ? clamp(dv.amount, 0, 1) : null };
    } else {
      hex = normHex(o.value) || '#808080';
      var t0 = hexToHsv(hex);
      h = (t0[1] > 0 && t0[2] > 0) || !isNum(o.hue) ? t0[0] : wrap360(o.hue);
      s = t0[1];
      v = t0[2];
      def = normHex(o.defaultValue);
    }
    var openHex = hex;
    // Hue mode H field: the hue itself for a range inside 0..360, else the hue wrapped to 0..360.
    var plainHue = !R.full && R.min >= 0 && R.max <= 360;

    // ---- elements ----
    var dropBtn = null, screenBtn = null;
    var tools = el('span', { class: 'gx-pop-tools' });
    if (eo !== false && viewerApi()) {
      dropBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-pop-drop', title: 'Pick from the image', 'aria-label': 'Pick a color from the image', 'aria-pressed': 'false' }, [icon('eyedropper', 15)]);
      tools.appendChild(dropBtn);
    }
    if (typeof window.EyeDropper === 'function') {
      screenBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-pop-screen', title: 'Sample screen: pick a color anywhere on the screen', 'aria-label': 'Sample screen' }, [icon('screen', 15)]);
      tools.appendChild(screenBtn);
    }
    var head = el('div', { class: 'gx-pop-head' }, [el('span', { class: 'gx-pop-title', text: title }), tools]);

    var sv = null, svCanvas = null, svCursor = null;
    if (!hueMode) {
      svCanvas = el('canvas', { 'aria-hidden': 'true' });
      svCursor = el('div', { class: 'gx-sv-cursor' });
      sv = el('div', { class: 'gx-sv', tabindex: '0', role: 'slider', 'aria-label': 'Saturation and brightness' }, [svCanvas, svCursor]);
    }
    var hueCanvas = el('canvas', { 'aria-hidden': 'true' });
    var hueCursor = el('div', { class: 'gx-hue-cursor' });
    var hueEl = el('div', {
      class: 'gx-hue' + (hueMode ? ' is-big' : ''), tabindex: '0', role: 'slider', 'aria-label': 'Hue',
      'aria-valuemin': String(Math.round(R.min)), 'aria-valuemax': String(Math.round(R.max))
    }, [hueCanvas, hueCursor]);
    var amtEl = null, amtCanvas = null, amtCursor = null;
    if (hueMode && hasAmt) {
      amtCanvas = el('canvas', { 'aria-hidden': 'true' });
      amtCursor = el('div', { class: 'gx-hue-cursor' });
      amtEl = el('div', { class: 'gx-hue gx-amt', tabindex: '0', role: 'slider', 'aria-label': 'Amount', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [amtCanvas, amtCursor]);
    }

    var defBtn = null;
    if (def) {
      var defHex = hueMode ? hueChipHex(def.hue, def.amount) : def;
      var defText = hueMode ? Math.round(wrap360(def.hue)) + '°' + (isNum(def.amount) ? ', ' + Math.round(def.amount * 100) + '%' : '') : def.toUpperCase();
      defBtn = el('button', { type: 'button', class: 'gx-default', title: 'Default ' + defText + ' (click to reset)', 'aria-label': 'Reset to the default, ' + defText }, [icon('reset', 12)]);
      defBtn.style.background = defHex;
    }

    var row, fieldsEl = null, oldBtn = null, newChip = null, hexIn = null, prevChip = null;
    var rgbF = [], hsbF = [], hueF = null, amtF = null;
    function field(opts, letter, title) {
      var lab = el('span', { class: 'gx-axis', text: letter, title: title + ' (drag to adjust, Shift = fine)' });
      opts.scrub = lab;
      var f = numberField(opts);
      fields.push(f);
      return { f: f, el: el('span', { class: 'gx-pf' }, [lab, f.el]) };
    }
    if (!hueMode) {
      oldBtn = el('button', { type: 'button', class: 'gx-cmp-old', title: 'Original ' + openHex.toUpperCase() + ' (click to restore)', 'aria-label': 'Restore original color' });
      oldBtn.style.background = openHex;
      newChip = el('span', { class: 'gx-cmp-new', 'aria-hidden': 'true' });
      hexIn = el('input', { class: 'gx-hexin', type: 'text', maxlength: '7', spellcheck: 'false', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', 'aria-label': 'Hex color' });
      row = el('div', { class: 'gx-pop-row' }, [el('div', { class: 'gx-cmp' }, [oldBtn, newChip]), el('div', { class: 'gx-hexin-wrap' }, [hexIn]), defBtn]);
      var rows = [];
      ['Red', 'Green', 'Blue'].forEach(function (name, i) {
        var x = field({ value: 0, min: 0, max: 255, step: 1, ariaLabel: name, onChange: function (val, info) { onRgb(i, val, info.final); } }, name.charAt(0), name);
        rgbF.push(x.f);
        rows.push(x.el);
      });
      [['Hue', 'H', { min: 0, max: 360, step: 1, wrap: 360, unit: '°' }], ['Saturation', 'S', { min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%' }],
        ['Brightness', 'B', { min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%' }]].forEach(function (spec, i) {
        var opts = spec[2];
        opts.value = 0;
        opts.ariaLabel = spec[0];
        opts.onChange = function (val, info) { onHsb(i, val, info.final); };
        var x = field(opts, spec[1], spec[0]);
        hsbF.push(x.f);
        rows.push(x.el);
      });
      fieldsEl = el('div', { class: 'gx-pop-fields' }, rows);
    } else {
      prevChip = el('span', { class: 'gx-pop-prev', 'aria-hidden': 'true' });
      var hx1 = field({
        value: plainHue ? h : wrap360(h), min: plainHue ? R.min : 0, max: plainHue ? R.max : 360, step: 1, wrap: plainHue ? 0 : 360, unit: '°', ariaLabel: 'Hue',
        onChange: function (val, info) { setHue(val, amt, info.final, 'hueField'); }
      }, 'H', 'Hue');
      hueF = hx1.f;
      var kids = [hx1.el];
      if (hasAmt) {
        var ax = field({ value: amt, min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%', ariaLabel: 'Amount', onChange: function (val, info) { setHue(h, val, info.final, 'amtField'); } }, 'A', 'Amount');
        amtF = ax.f;
        kids.push(ax.el);
      }
      row = el('div', { class: 'gx-pop-row' }, [prevChip, el('div', { class: 'gx-pop-hfields' }, kids), defBtn]);
    }

    var recentGrid = null, recentWrap = null;
    if (recentKey) {
      recentGrid = el('div', { class: 'gx-swatches', role: 'group', 'aria-label': 'Recent colors' });
      recentWrap = el('div', { class: 'gx-pop-recent' }, [el('div', { class: 'gx-pop-label', text: 'Recent' }), recentGrid]);
    }

    var popEl = el('div', { class: 'gx-w gx-pop' + (hueMode ? ' is-hue' : ''), role: 'dialog', 'aria-label': title + ' picker' },
      [head, sv, hueEl, amtEl, row, fieldsEl, recentWrap]);
    doc.body.appendChild(popEl);

    // ---- drawing ----
    function drawSV() {
      if (!sv) return;
      var ctx = sizeCanvas(svCanvas, sv.clientWidth || 206, sv.clientHeight || 132);
      if (!ctx) return;
      drawnHue = h;
      var W = svCanvas.width, H = svCanvas.height;
      ctx.fillStyle = cssRgb(hsvInto(h, 1, 1, [0, 0, 0]));
      ctx.fillRect(0, 0, W, H);
      var g1 = ctx.createLinearGradient(0, 0, W, 0);
      g1.addColorStop(0, 'rgba(255,255,255,1)');
      g1.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, W, H);
      var g2 = ctx.createLinearGradient(0, 0, 0, H);
      g2.addColorStop(0, 'rgba(0,0,0,0)');
      g2.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, H);
    }
    function drawStrip(canvas, box, from, to, sat, val) {
      var ctx = sizeCanvas(canvas, box.clientWidth || 206, box.clientHeight || 12);
      if (!ctx) return;
      var W = canvas.width, H = canvas.height, g = ctx.createLinearGradient(0, 0, W, 0), c = [0, 0, 0];
      var n = Math.max(2, Math.ceil(Math.abs(to - from) / 15) + 1);
      for (var i = 0; i < n; i++) g.addColorStop(i / (n - 1), cssRgb(hsvInto(from + (to - from) * i / (n - 1), sat, val, c)));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    function drawAmt() {
      if (!amtEl) return;
      var ctx = sizeCanvas(amtCanvas, amtEl.clientWidth || 206, amtEl.clientHeight || 12);
      if (!ctx) return;
      var W = amtCanvas.width, H = amtCanvas.height, g = ctx.createLinearGradient(0, 0, W, 0), c = [0, 0, 0];
      g.addColorStop(0, cssRgb(hsvInto(h, 0, 0.62, c)));
      g.addColorStop(1, cssRgb(hsvInto(h, 1, 0.95, c)));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    /** Repaints everything but the control that made the change (`from`). */
    function paint(from) {
      var hueCss = cssRgb(hsvInto(h, 1, 1, [0, 0, 0]));
      if (hueMode) {
        hueCursor.style.left = (clamp((h - R.min) / (R.max - R.min), 0, 1) * 100) + '%';
        hueCursor.style.background = hueCss;
        hueEl.setAttribute('aria-valuenow', String(Math.round(h)));
        hueEl.setAttribute('aria-valuetext', Math.round(wrap360(h)) + ' degrees');
        if (amtEl) {
          drawAmt();
          amtCursor.style.left = (amt * 100) + '%';
          amtCursor.style.background = hueChipHex(h, amt);
          amtEl.setAttribute('aria-valuenow', String(Math.round(amt * 100)));
          amtEl.setAttribute('aria-valuetext', Math.round(amt * 100) + '%');
        }
        prevChip.style.background = hueChipHex(h, amt);
        if (from !== 'hueField') hueF.setValue(plainHue ? h : wrap360(h));
        if (amtF && from !== 'amtField') amtF.setValue(amt);
      } else {
        if (drawnHue !== h) drawSV();
        svCursor.style.left = (s * 100) + '%';
        svCursor.style.top = ((1 - v) * 100) + '%';
        svCursor.style.background = hex;
        hueCursor.style.left = (h / 360 * 100) + '%';
        hueCursor.style.background = hueCss;
        newChip.style.background = hex;
        sv.setAttribute('aria-valuetext', 'Saturation ' + Math.round(s * 100) + '%, brightness ' + Math.round(v * 100) + '%');
        hueEl.setAttribute('aria-valuenow', String(Math.round(h)));
        if (from !== 'hex' && !(hexEditing && doc.activeElement === hexIn)) hexIn.value = hex.slice(1).toUpperCase();
        if (from !== 'rgb') { var c = hexToRgb255(hex); for (var i = 0; i < 3; i++) rgbF[i].setValue(c[i]); }
        if (from !== 'hsb') { hsbF[0].setValue(h); hsbF[1].setValue(s); hsbF[2].setValue(v); }
        markRecent();
      }
    }

    // ---- changes ----
    function out() { return hueMode ? { hue: h, amount: hasAmt ? amt : null } : hex; }
    function emit(final) {
      pending = !final;
      onInput(out(), { final: !!final });
    }
    /** Shows a colour without calling back (setValue / a pick the caller applies). */
    function showHex(hx) {
      if (hx === hex) return;
      hex = hx;
      var t = hexToHsv(hex);
      if (t[1] > 0 && t[2] > 0) h = t[0];
      s = t[1];
      v = t[2];
      paint(null);
    }
    function setHex(hx, final, from) {
      hx = normHex(hx);
      if (!hx) return;
      if (hx !== hex) {
        hex = hx;
        if (from !== 'hsb') {
          var t = hexToHsv(hex);
          if (t[1] > 0 && t[2] > 0) h = t[0];
          s = t[1];
          v = t[2];
        }
        paint(from);
        emit(final);
      } else if (final && pending) emit(true);
    }
    /** From the square / hue strip / H S B fields: h, s, v are set, the hex follows. */
    function applyHSV(final, from) {
      var hx = hsvToHex(h, s, v);
      if (hx !== hex) { hex = hx; paint(from); emit(final); }
      else { paint(from); if (final && pending) emit(true); }
    }
    function setHue(nh, na, final, from) {
      nh = Math.round(hueInto(isNum(nh) ? nh : h, R));
      if (nh > R.max) nh = Math.floor(R.max);
      if (nh < R.min) nh = Math.ceil(R.min);
      var nAmt = hasAmt ? Math.round(clamp(isNum(na) ? na : amt, 0, 1) * 100) / 100 : null;
      if (nh !== h || nAmt !== amt) { h = nh; amt = nAmt; paint(from); emit(final); }
      else {
        if (from === 'hueField' || from === 'amtField') paint(null); // show the clamped value
        if (final && pending) emit(true);
      }
    }
    function onRgb(i, val, final) {
      var c = hexToRgb255(hex);
      c[i] = Math.round(clamp(val, 0, 255));
      setHex(rgb255Hex(c), final, 'rgb');
    }
    function onHsb(i, val, final) {
      if (i === 0) h = wrap360(val); else if (i === 1) s = clamp(val, 0, 1); else v = clamp(val, 0, 1);
      applyHSV(final, 'hsb');
    }

    // ---- pointer + keyboard on the square and strips ----
    var rect = null;
    if (sv) {
      pointerDrag(sv, bag, {
        start: function (e) { rect = sv.getBoundingClientRect(); focusQuiet(sv); svAt(e); return true; },
        move: function (e) { svAt(e); },
        end: function () { if (pending) emit(true); }
      });
    }
    function svAt(e) {
      if (!rect || !(rect.width > 0)) return;
      s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      v = 1 - clamp((e.clientY - rect.top) / rect.height, 0, 1);
      applyHSV(false, 'sv');
    }
    pointerDrag(hueEl, bag, {
      start: function (e) { rect = hueEl.getBoundingClientRect(); focusQuiet(hueEl); hueAt(e); return true; },
      move: function (e) { hueAt(e); },
      end: function () { if (pending) emit(true); }
    });
    function hueAt(e) {
      if (!rect || !(rect.width > 0)) return;
      var t = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      if (hueMode) setHue(R.min + t * (R.max - R.min), amt, false, 'hue');
      else { h = t * 360; applyHSV(false, 'hue'); }
    }
    if (amtEl) {
      pointerDrag(amtEl, bag, {
        start: function (e) { rect = amtEl.getBoundingClientRect(); focusQuiet(amtEl); amtAt(e); return true; },
        move: function (e) { amtAt(e); },
        end: function () { if (pending) emit(true); }
      });
    }
    function amtAt(e) {
      if (!rect || !(rect.width > 0)) return;
      setHue(h, clamp((e.clientX - rect.left) / rect.width, 0, 1), false, 'amt');
    }
    function arrowKey(e, apply) {
      var k = e.key, big = e.shiftKey;
      if (!/^Arrow/.test(k)) return;
      e.preventDefault();
      e.stopPropagation();
      keyPending = true;
      apply(k, big);
    }
    if (sv) {
      bag.on(sv, 'keydown', function (e) {
        arrowKey(e, function (k, big) {
          var d = big ? 0.1 : 0.01;
          if (k === 'ArrowLeft') s = clamp(s - d, 0, 1);
          else if (k === 'ArrowRight') s = clamp(s + d, 0, 1);
          else if (k === 'ArrowUp') v = clamp(v + d, 0, 1);
          else v = clamp(v - d, 0, 1);
          applyHSV(false, 'sv');
        });
      });
    }
    bag.on(hueEl, 'keydown', function (e) {
      arrowKey(e, function (k, big) {
        var d = (k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : 1) * (big ? 10 : 1);
        if (hueMode) setHue(clamp(h + d, R.min, R.max), amt, false, 'hue');
        else { h = clamp(h + d, 0, 360); applyHSV(false, 'hue'); }
      });
    });
    if (amtEl) {
      bag.on(amtEl, 'keydown', function (e) {
        arrowKey(e, function (k, big) {
          setHue(h, amt + (k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : 1) * (big ? 0.1 : 0.01), false, 'amt');
        });
      });
    }
    function keyUp(e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    }
    [sv, hueEl, amtEl].forEach(function (n) { if (n) { bag.on(n, 'keyup', keyUp); bag.on(n, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } }); } });

    // ---- hex field: live while 6 digits are typed, commit on Enter (which also closes) / blur ----
    function commitHex() {
      var hx = normHex(hexIn.value);
      hexEditing = false;
      if (!hx) {
        hexIn.classList.add('is-invalid');
        setTimeout(function () { hexIn.classList.remove('is-invalid'); }, 900);
        hexIn.value = hex.slice(1).toUpperCase();
        if (pending) emit(true);
        return;
      }
      hexIn.classList.remove('is-invalid');
      setHex(hx, true, 'hex');
      hexIn.value = hex.slice(1).toUpperCase();
    }
    if (hexIn) {
      bag.on(hexIn, 'focus', function () { hexIn.select(); });
      bag.on(hexIn, 'input', function () {
        hexEditing = true;
        var raw = hexIn.value.replace(/^#/, '');
        var hx = raw.length === 6 ? normHex(raw) : null;
        hexIn.classList.toggle('is-invalid', raw.length >= 6 && !hx);
        if (hx) setHex(hx, false, 'hex');
      });
      bag.on(hexIn, 'blur', function () { if (hexEditing) commitHex(); });
      bag.on(hexIn, 'keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); commitHex(); close(true); return; }
        if (e.key === 'Escape' || e.key === 'Tab') return;
        if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
      });
      bag.on(oldBtn, 'click', function () { setHex(openHex, true, null); });
    }
    if (defBtn) {
      bag.on(defBtn, 'click', function () {
        if (hueMode) setHue(def.hue, isNum(def.amount) ? def.amount : amt, true, null);
        else setHex(def, true, null);
      });
    }

    // ---- recent colours ----
    function paintRecents(list) {
      if (!recentGrid || closed) return;
      // A colour used again moves to the front: keep the keyboard focus on it.
      var focused = recentGrid.contains(doc.activeElement) ? doc.activeElement._gxHex : null, keep = null;
      while (recentGrid.firstChild) recentGrid.removeChild(recentGrid.firstChild);
      var tabbable = false;
      list.forEach(function (c) {
        var noHue = hueMode && !hueOfHex(c);
        // One tab stop for the row (arrow keys move inside it).
        var b = el('button', { type: 'button', class: 'gx-swatch', title: c.toUpperCase() + (noHue ? ' (no hue)' : ''), 'aria-label': c.toUpperCase(), tabindex: !noHue && !tabbable ? '0' : '-1', disabled: noHue });
        if (!noHue) tabbable = true;
        if (!noHue && c === focused) keep = b;
        b.style.background = c;
        b._gxHex = c;
        recentGrid.appendChild(b);
      });
      if (keep) {
        Array.prototype.forEach.call(recentGrid.childNodes, function (b) { b.tabIndex = b === keep ? 0 : -1; });
        focusQuiet(keep);
      }
      recentWrap.style.display = list.length ? '' : 'none';
      markRecent();
      if (api) position(); // the popover may have grown
    }
    function markRecent() {
      if (!recentGrid) return;
      for (var i = 0; i < recentGrid.childNodes.length; i++) {
        var b = recentGrid.childNodes[i];
        b.classList.toggle('is-on', !hueMode && b._gxHex === hex);
      }
    }
    if (recentGrid) {
      bag.on(recentGrid, 'click', function (e) {
        var hx = e.target && e.target._gxHex;
        if (!hx) return;
        if (hueMode) takeSample(hx, { final: true }); else setHex(hx, true, null);
      });
      bag.on(recentGrid, 'keydown', function (e) {
        var list = Array.prototype.filter.call(recentGrid.childNodes, function (b) { return !b.disabled; });
        var i = list.indexOf(doc.activeElement), k = e.key, j = -1;
        if (i < 0) return;
        if (k === 'ArrowRight') j = Math.min(list.length - 1, i + 1);
        else if (k === 'ArrowLeft') j = Math.max(0, i - 1);
        else if (k === 'ArrowDown') j = Math.min(list.length - 1, i + 8);
        else if (k === 'ArrowUp') j = Math.max(0, i - 8);
        else if (k === 'Home') j = 0;
        else if (k === 'End') j = list.length - 1;
        else return;
        e.preventDefault();
        e.stopPropagation();
        list.forEach(function (b, n) { b.tabIndex = n === j ? 0 : -1; });
        focusQuiet(list[j]);
      });
      paintRecents(recentEntry(recentKey).list);
      unsubscribe = recentSubscribe(recentKey, paintRecents);
      recentLoad(recentKey);
    }

    // ---- picks: the eyedropper, Sample screen, recent colours in hue mode ----
    function takeSample(sample, info) {
      if (closed) return;
      var final = !info || info.final !== false;
      var single = !isSampleList(sample), hx = sampleHex(sample);
      if (eo && typeof eo.onSample === 'function') {
        eo.onSample(sample, { final: final });
        if (!hueMode && single && hx) showHex(hx); // the caller applies it; show what was picked
      } else if (hueMode) {
        var ha = hueOfHex(hx);
        if (ha) setHue(ha.hue, hasAmt ? ha.amount : amt, final, null);
        else if (final && pending) emit(true);
      } else if (hx) setHex(hx, final, null);
      if (final && single && hx && recentKey && (!hueMode || hueOfHex(hx))) recentPush(recentKey, hx);
    }
    function setDropping(sess) {
      dropping = sess || null;
      popEl.classList.toggle('is-dropping', !!dropping);
      if (dropBtn) {
        dropBtn.classList.toggle('is-active', !!dropping);
        dropBtn.setAttribute('aria-pressed', dropping ? 'true' : 'false');
      }
    }
    if (dropBtn) {
      bag.on(dropBtn, 'click', function () {
        if (dropping) { dropping.cancel(); return; }
        var sess = null;
        sess = startEyedrop(eo, takeSample, function () { if (dropping && dropping === sess) setDropping(null); });
        if (sess) setDropping(sess);
      });
    }
    // While its eyedropper runs the popover looks inert (.is-dropping) but keeps its pointer
    // events: a press anywhere on it except the lit eyedropper only stops the pick. That press
    // and the click after it are swallowed here, in the capture phase, so neither a control of
    // the popover nor anything under it acts on them.
    var swallowClick = false;
    bag.on(popEl, 'pointerdown', function (e) {
      swallowClick = false;
      if (!dropping || (dropBtn && dropBtn.contains(e.target))) return;
      swallowClick = true;
      e.preventDefault();
      e.stopPropagation();
      dropping.cancel(); // its onEnd clears .is-dropping
    }, true);
    bag.on(popEl, 'mousedown', function (e) { if (swallowClick) { e.preventDefault(); e.stopPropagation(); } }, true);
    bag.on(popEl, 'click', function (e) {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    bag.on(popEl, 'keydown', function () { swallowClick = false; }, true);
    if (screenBtn) {
      bag.on(screenBtn, 'click', function () {
        var ED = window.EyeDropper, ed;
        if (typeof ED !== 'function') return;
        try { ed = new ED(); } catch (e) { return; }
        screening = true;
        Promise.resolve(ed.open()).then(function (r) {
          screening = false;
          var hx = r && normHex(r.sRGBHex);
          if (hx) takeSample(hx, { final: true });
        }, function () { screening = false; });
      });
    }

    // ---- dismissal + position ----
    // Not while any eyedropper runs (this one's, or the app's for the same colour: its I key):
    // a click on the image is a pick, and the popover shows the picked colour.
    function picking() {
      var V = viewerApi();
      return !!(dropping || screening || (V && typeof V.eyedropperActive === 'function' && V.eyedropperActive()));
    }
    bag.on(doc, 'pointerdown', function (e) {
      if (picking()) return;
      if (!popEl.contains(e.target) && !(anchor && anchor.contains(e.target))) close(false);
    }, true);
    bag.on(doc, 'keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    }, true);
    bag.on(popEl, 'focusout', function (e) {
      if (picking()) return;
      var t = e.relatedTarget;
      if (t && !popEl.contains(t) && !(anchor && anchor.contains(t))) close(false);
    });
    function position() {
      if (closed) return;
      var vw = window.innerWidth || doc.documentElement.clientWidth, vh = window.innerHeight || doc.documentElement.clientHeight;
      var r = anchor ? anchor.getBoundingClientRect() : { left: vw / 2, right: vw / 2, top: vh / 3, bottom: vh / 3 };
      var pw = popEl.offsetWidth, ph = popEl.offsetHeight, m = 8, gap = 6;
      var left = clamp(r.right - pw, m, Math.max(m, vw - pw - m));
      var top = r.bottom + gap, above = false;
      if (top + ph > vh - m && r.top - gap - ph >= m) { top = r.top - gap - ph; above = true; }
      top = clamp(top, m, Math.max(m, vh - ph - m));
      popEl.style.left = Math.round(left) + 'px';
      popEl.style.top = Math.round(top) + 'px';
      popEl.classList.toggle('is-above', above);
    }
    bag.on(window, 'resize', position);
    bag.on(doc, 'scroll', function (e) { if (!popEl.contains(e.target)) position(); }, true);

    function close(returnFocus) {
      if (closed) return;
      if (dropping) dropping.cancel(); // its onCancel runs while the popover is still there
      closed = true;
      if (pending) emit(true);
      if (!hueMode && recentKey && hex !== openHex) recentPush(recentKey, hex);
      if (unsubscribe) unsubscribe();
      bag.clear();
      fields.forEach(function (f) { f.destroy(); });
      detach(popEl);
      if (openPopover === api) openPopover = null;
      try { onClose(); } catch (e) { if (window.console) console.error(e); }
      if (returnFocus && anchor) focusQuiet(anchor);
    }

    var api = {
      el: popEl,
      /** Shows a new value without calling back ('#rrggbb', or in hue mode hue° / { hue, amount }). */
      sync: function (val) {
        if (closed) return;
        if (!hueMode) { var hx = normHex(val); if (hx) showHex(hx); return; }
        var hv2 = hueValueOf(val);
        var nh = isNum(hv2.hue) ? Math.round(hueInto(hv2.hue, R)) : h;
        var na = hasAmt && isNum(hv2.amount) ? Math.round(clamp(hv2.amount, 0, 1) * 100) / 100 : amt;
        if (nh !== h || na !== amt) { h = nh; amt = na; paint(null); }
      },
      getValue: out,
      close: function (returnFocus) { close(!!returnFocus); },
      isOpen: function () { return !closed; }
    };
    openPopover = api;
    drawStrip(hueCanvas, hueEl, hueMode ? R.min : 0, hueMode ? R.max : 360, 1, 1);
    drawSV();
    paint(null);
    position();
    focusQuiet(hueMode ? hueEl : sv);
    raf(function () { if (!closed) popEl.classList.add('is-open'); });
    return api;
  }

  // ---------------------------------------------------------------------------
  // colorSwatch({ label, value: '#rrggbb', hint, defaultValue, recentKey, eyedropper,
  //               onInput(hex, { final }) })
  // A swatch button that opens colorPopover. defaultValue: double-click the label resets.
  // eyedropper (as colorPopover's): also adds an eyedropper button beside the swatch, so a colour
  // can be picked from the image without opening the popover (hidden when there is no viewer).
  // ---------------------------------------------------------------------------
  function colorSwatch(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = normHex(o.value) || '#808080';
    var def = normHex(o.defaultValue);
    var recentKey = recentKeyOf(o.recentKey);
    var eo = o.eyedropper === false || o.eyedropper === null ? false : (o.eyedropper && typeof o.eyedropper === 'object' ? o.eyedropper : {});
    var lastHue = hexToHsv(value)[0];
    var pending = false, pop = null, session = null, dropShown = false;
    var id = uid('co');

    var tip = [];
    if (o.hint) tip.push(o.hint);
    if (def) tip.push('Double-click to reset');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: tip.length ? tip.join('\n') : null });
    var chip = el('span', { class: 'gx-chip', 'aria-hidden': 'true' });
    var hexText = el('span', { class: 'gx-hex', 'aria-hidden': 'true' });
    var btn = el('button', { type: 'button', class: 'gx-swatch-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [chip, hexText]);
    if (o.hint) btn.title = o.hint;
    var drop = eo !== false && viewerApi() ? dropper({ title: eo.buttonTitle || 'Pick a color from the image', onClick: toggleDrop }) : null;
    var root = el('div', { class: 'gx-w gx-color' }, [label, el('span', { class: 'gx-color-tools' }, [drop && drop.el, btn])]);

    function paintButton() {
      chip.style.background = value;
      hexText.textContent = value.toUpperCase();
      btn.setAttribute('aria-label', (o.label ? o.label + ': ' : 'Color: ') + value.toUpperCase());
    }
    function emit(final) {
      pending = !final;
      onInput(value, { final: !!final });
    }
    function set(hx, final) {
      hx = normHex(hx);
      if (!hx) return;
      if (hx !== value) {
        value = hx;
        var t = hexToHsv(value);
        if (t[1] > 0 && t[2] > 0) lastHue = t[0];
        paintButton();
        emit(final);
      } else if (final && pending) emit(true);
    }
    function paintDrop() { if (drop) drop.setActive(!!session || dropShown); }
    /** A sample from the swatch's own eyedropper button. */
    function take(sample, info) {
      var final = !info || info.final !== false, hx = sampleHex(sample);
      if (typeof eo.onSample === 'function') eo.onSample(sample, { final: final });
      else if (hx) set(hx, final);
      if (final && hx && recentKey && !isSampleList(sample)) recentPush(recentKey, hx);
    }
    function toggleDrop() {
      var V = viewerApi();
      if (session) { session.cancel(); return; }
      if (dropShown && V && typeof V.cancelEyedropper === 'function') { V.cancelEyedropper(); return; } // lit by the app (its I key)
      var sess = null;
      sess = startEyedrop(eo, take, function () { if (session && session === sess) { session = null; paintDrop(); } });
      if (sess) { session = sess; paintDrop(); }
    }

    function open() {
      if (pop) return;
      pop = colorPopover({
        anchor: btn, value: value, hue: lastHue, title: o.label || 'Color', defaultValue: def, eyedropper: eo, recentKey: recentKey,
        onInput: function (hx, info) { set(hx, !!info.final); },
        onClose: function () {
          pop = null;
          btn.setAttribute('aria-expanded', 'false');
          if (pending) emit(true);
        }
      });
      btn.setAttribute('aria-expanded', 'true');
    }
    function close(returnFocus) { if (pop) pop.close(returnFocus); }

    bag.on(btn, 'click', function () { if (pop) close(true); else open(); });
    bag.on(btn, 'keydown', function (e) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !pop) { e.preventDefault(); open(); }
    });
    bag.on(label, 'dblclick', function (e) {
      if (!def) return;
      e.preventDefault();
      set(def, true);
      if (pop) pop.sync(value);
    });

    paintButton();
    return {
      el: root,
      setValue: function (v) {
        var hx = normHex(v);
        if (!hx || hx === value) return;
        value = hx;
        paintButton();
        if (pop) pop.sync(hx);
      },
      getValue: function () { return value; },
      open: open,
      close: function () { close(false); },
      /** Lights the eyedropper button while the app runs a pick for this colour (e.g. its I key). */
      setDropActive: function (on) { dropShown = !!on; paintDrop(); },
      setDisabled: function (d) {
        if (d) { close(false); if (session) session.cancel(); }
        setDisabled(root, d);
      },
      destroy: function () {
        onInput = noop;
        if (session) session.cancel();
        close(false);
        bag.clear();
        if (drop) drop.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // colorWheel({ label, value: { angle, amount }, size, actions, onInput(v, { final }) })
  // Vectorscope-style wheel: a hue sits at ChimeraFX.color.vectorscopeAngle(hue),
  // saturation grows outward. Dragging anywhere moves the puck relatively (1:1,
  // Shift = 10x finer); amount = distance / radius (<= 1); double-click resets.
  // actions: element(s) at the left of the head, opposite the reset button (e.g. an
  // eyedropper button); LS.pick.wheelColor(v) is the colour drawn under the puck.
  // ---------------------------------------------------------------------------
  var VS = null;
  /** Angle -> HSV hue lookup built from the engine's vectorscopeAngle (monotonic in hue). */
  function vsTable() {
    if (VS) return VS;
    var E = engine(), M = 2048, hue = new Float32Array(M), a0 = 0, m;
    if (E && E.color && typeof E.color.vectorscopeAngle === 'function') {
      var N = 1440, ang = new Float64Array(N + 1), prev = E.color.vectorscopeAngle(0);
      ang[0] = a0 = prev;
      for (var k = 1; k <= N; k++) {
        var a = E.color.vectorscopeAngle(k * 360 / N);
        while (a < prev - Math.PI) a += TAU;
        while (a > prev + Math.PI) a -= TAU;
        ang[k] = a;
        prev = a;
      }
      var j = 0;
      for (m = 0; m < M; m++) {
        var target = a0 + m * TAU / M;
        while (j < N - 1 && ang[j + 1] < target) j++;
        var span = ang[j + 1] - ang[j];
        hue[m] = (j + clamp(span > 0 ? (target - ang[j]) / span : 0, 0, 1)) * 360 / N;
      }
    } else {
      for (m = 0; m < M; m++) hue[m] = m * 360 / M; // plain HSV wheel if the engine is missing
    }
    VS = { a0: a0, M: M, hue: hue };
    return VS;
  }
  function hueAtAngle(T, rad) {
    var t = (rad - T.a0) / TAU;
    t -= Math.floor(t);
    var f = t * T.M, i = f | 0, fr = f - i;
    if (i >= T.M) { i = 0; fr = 0; }
    var h0 = T.hue[i], h1 = i + 1 < T.M ? T.hue[i + 1] : T.hue[0] + 360;
    var hh = h0 + (h1 - h0) * fr;
    return hh >= 360 ? hh - 360 : hh;
  }
  function vsAngle(hueDeg) {
    var E = engine();
    if (E && E.color && typeof E.color.vectorscopeAngle === 'function') return E.color.vectorscopeAngle(hueDeg);
    return hueDeg * Math.PI / 180;
  }
  function hueFromVs(rad) {
    var E = engine();
    if (E && E.color && typeof E.color.hueFromVectorscopeAngle === 'function') return E.color.hueFromVectorscopeAngle(rad);
    return wrap360(rad * 180 / Math.PI);
  }

  var WHEEL_INSET = 2;     // css px between the canvas edge and the colored disc
  var wheelCache = {};
  /** Static wheel bitmap (device pixels), shared by all wheels of the same size. */
  function wheelBitmap(sizeCss, ratio) {
    var px = Math.max(16, Math.round(sizeCss * ratio)), key = px + '@' + ratio;
    if (wheelCache[key]) return wheelCache[key];
    var T = vsTable();
    var cv = doc.createElement('canvas');
    cv.width = px;
    cv.height = px;
    var ctx = cv.getContext('2d');
    if (!ctx) return cv;
    var img = ctx.createImageData(px, px), d = img.data;
    var c = px / 2, R = c - WHEEL_INSET * ratio, rim = 2 * ratio, rgb = [0, 0, 0];
    for (var y = 0; y < px; y++) {
      var dy = c - (y + 0.5);
      for (var x = 0; x < px; x++) {
        var dx = x + 0.5 - c, rr = Math.sqrt(dx * dx + dy * dy);
        if (rr > R + 1) continue; // stays transparent
        var t = rr < R ? rr / R : 1, hh = hueAtAngle(T, Math.atan2(dy, dx)), sat, val;
        if (rr > R - rim) { sat = 0.9; val = 0.9; }                      // vivid hue rim
        else { sat = 0.84 * Math.pow(t, 1.3); val = 0.28 + 0.44 * Math.pow(t, 0.85); }
        hsvInto(hh, sat, val, rgb);
        var o = (y * px + x) * 4;
        d[o] = rgb[0] * 255;
        d[o + 1] = rgb[1] * 255;
        d[o + 2] = rgb[2] * 255;
        d[o + 3] = 255 * clamp(R + 0.5 - rr, 0, 1);
      }
    }
    ctx.putImageData(img, 0, 0);
    // Graticule: rings at 25/50/75 %, axes, a dark line inside the rim, outer edge.
    ctx.lineWidth = Math.max(1, ratio * 0.75);
    ctx.strokeStyle = 'rgba(0,0,0,0.17)';
    for (var q = 1; q <= 3; q++) { ctx.beginPath(); ctx.arc(c, c, (R - rim) * q / 4, 0, TAU); ctx.stroke(); }
    ctx.beginPath();
    ctx.moveTo(c - R + rim, c); ctx.lineTo(c + R - rim, c);
    ctx.moveTo(c, c - R + rim); ctx.lineTo(c, c + R - rim);
    ctx.strokeStyle = 'rgba(0,0,0,0.14)';
    ctx.stroke();
    ctx.lineWidth = ratio;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath(); ctx.arc(c, c, R - rim, 0, TAU); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.beginPath(); ctx.arc(c, c, R + 0.5 * ratio, 0, TAU); ctx.stroke();
    wheelCache[key] = cv;
    return cv;
  }

  function normWheel(v) {
    v = v || {};
    return { angle: Math.round(wrap360(isNum(v.angle) ? v.angle : 0) * 10) / 10 % 360, amount: Math.round(clamp(isNum(v.amount) ? v.amount : 0, 0, 1) * 1000) / 1000 };
  }

  function colorWheel(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var size = clamp(Math.round(isNum(o.size) ? o.size : 120), 60, 480);
    var c = size / 2, R = c - WHEEL_INSET;
    var value = normWheel(o.value);
    var pending = false, keyPending = false, drag = null, drawnRatio = 0, destroyed = false;
    var id = uid('wh');

    var root = el('div', { class: 'gx-w gx-wheel' });
    root.style.setProperty('--gx-wheel-size', size + 'px');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var resetBtn = el('button', { type: 'button', class: 'gx-icon-btn gx-wheel-reset', title: 'Reset (or double-click the wheel)', 'aria-label': 'Reset ' + (o.label || 'wheel') }, [icon('reset', 14)]);
    var actions = o.actions ? el('span', { class: 'gx-wheel-actions' }, o.actions) : null;
    var head = el('div', { class: 'gx-wheel-head' }, [actions, label, resetBtn]);
    var canvas = el('canvas', { 'aria-hidden': 'true' });
    var svg = svgEl('svg', { viewBox: '0 0 ' + size + ' ' + size, 'aria-hidden': 'true', focusable: 'false' });
    var cc = c + 0.5;
    svg.appendChild(svgEl('path', { d: 'M' + (cc - 5) + ' ' + cc + 'h10M' + cc + ' ' + (cc - 5) + 'v10', stroke: 'rgba(255,255,255,0.42)', 'stroke-width': 1, fill: 'none' }));
    var vec = svgEl('line', { x1: c, y1: c, x2: c, y2: c, stroke: 'rgba(255,255,255,0.6)', 'stroke-width': 1, 'stroke-linecap': 'round' });
    svg.appendChild(vec);
    var puck = svgEl('g', {});
    puck.appendChild(svgEl('circle', { r: 6.5, fill: 'none', stroke: 'rgba(0,0,0,0.55)', 'stroke-width': 3 }));
    puck.appendChild(svgEl('circle', { r: 6.5, fill: 'rgba(255,255,255,0.08)', stroke: '#fff', 'stroke-width': 1.5 }));
    puck.appendChild(svgEl('path', { d: 'M-2.5 0h5M0 -2.5v5', stroke: '#fff', 'stroke-width': 1, 'stroke-linecap': 'round' }));
    svg.appendChild(puck);
    var pad = el('div', { class: 'gx-wheel-pad', tabindex: '0', role: 'slider', 'aria-roledescription': 'color wheel' }, [canvas, svg]);
    if (o.label) pad.setAttribute('aria-labelledby', id + '-label'); else pad.setAttribute('aria-label', 'Color wheel');

    var hueLab = el('span', { class: 'gx-axis', text: 'H', title: 'Hue angle (drag to adjust, Shift = fine)' });
    var amtLab = el('span', { class: 'gx-axis', text: 'A', title: 'Amount (drag to adjust, Shift = fine)' });
    var hueField = numberField({
      value: value.angle, min: 0, max: 360, step: 1, wrap: 360, unit: '°', ariaLabel: (o.label || 'Wheel') + ' hue', scrub: hueLab,
      onChange: function (v, info) { change({ angle: v, amount: value.amount }, info.final); }
    });
    var amtField = numberField({
      value: value.amount, min: 0, max: 1, step: 0.01, scale: 100, decimals: 0, unit: '%', ariaLabel: (o.label || 'Wheel') + ' amount', scrub: amtLab,
      onChange: function (v, info) { change({ angle: value.angle, amount: v }, info.final); }
    });
    var readout = el('div', { class: 'gx-wheel-readout' }, [
      el('span', { class: 'gx-pf' }, [hueLab, hueField.el]),
      el('span', { class: 'gx-pf' }, [amtLab, amtField.el])
    ]);
    var foot = el('div', { class: 'gx-wheel-foot' });
    appendAll(root, [head, pad, readout, foot]);

    function drawWheel() {
      var r = pixelRatio();
      if (r === drawnRatio) return;
      drawnRatio = r;
      var ctx = sizeCanvas(canvas, size, size);
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(wheelBitmap(size, r), 0, 0, canvas.width, canvas.height);
    }
    function posOf(v) {
      var a = vsAngle(v.angle);
      return { x: Math.cos(a) * v.amount, y: Math.sin(a) * v.amount };
    }
    function fromPos(x, y) {
      var m = Math.sqrt(x * x + y * y);
      var amt = Math.round(Math.min(1, m) * 1000) / 1000;
      var ang = amt > 0 ? Math.round(hueFromVs(Math.atan2(y, x)) * 10) / 10 % 360 : value.angle;
      return { angle: ang, amount: amt };
    }
    function paint() {
      drawWheel();
      var p = posOf(value), px = c + p.x * R, py = c - p.y * R;
      puck.setAttribute('transform', 'translate(' + px.toFixed(2) + ' ' + py.toFixed(2) + ')');
      vec.setAttribute('x2', px.toFixed(2));
      vec.setAttribute('y2', py.toFixed(2));
      vec.style.opacity = value.amount > 0.004 ? '1' : '0';
      hueField.setValue(value.angle);
      amtField.setValue(value.amount);
      hueField.setMuted(!(value.amount > 0));
      var modified = value.amount > 0;
      root.classList.toggle('gx-modified', modified);
      resetBtn.disabled = !modified && value.angle === 0;
      pad.setAttribute('aria-valuetext', 'Hue ' + Math.round(value.angle) + ' degrees, amount ' + Math.round(value.amount * 100) + ' percent');
    }
    function emit(final) {
      pending = !final;
      onInput({ angle: value.angle, amount: value.amount }, { final: !!final });
    }
    function change(nv, final) {
      nv = normWheel(nv);
      if (nv.angle !== value.angle || nv.amount !== value.amount) { value = nv; paint(); emit(final); }
      else if (final && pending) emit(true);
    }
    function reset() { change({ angle: 0, amount: 0 }, true); }

    var gesture = pointerDrag(pad, bag, {
      start: function (e) {
        var rect = pad.getBoundingClientRect();
        if (!(rect.width > 0)) return false;
        if (doc.activeElement !== pad) focusQuiet(pad);
        drag = { R: R * rect.width / size, x0: e.clientX, y0: e.clientY, p0: posOf(value), cur: null, fine: !!e.shiftKey };
        root.classList.add('is-dragging');
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var fine = !!e.shiftKey;
        if (fine !== d.fine) { d.p0 = d.cur || d.p0; d.x0 = e.clientX; d.y0 = e.clientY; d.fine = fine; }
        var k = (fine ? 0.1 : 1) / d.R;
        var x = d.p0.x + (e.clientX - d.x0) * k, y = d.p0.y - (e.clientY - d.y0) * k;
        var m = Math.sqrt(x * x + y * y);
        if (m > 1) { x /= m; y /= m; }
        d.cur = { x: x, y: y };
        change(fromPos(x, y), false);
      },
      end: function () {
        drag = null;
        root.classList.remove('is-dragging');
        if (pending && !destroyed) emit(true);
      }
    });
    bag.on(pad, 'dblclick', function (e) { e.preventDefault(); reset(); });
    bag.on(resetBtn, 'click', reset);
    bag.on(pad, 'keydown', function (e) {
      var st = e.shiftKey ? 0.1 : 0.01, dx = 0, dy = 0, k = e.key;
      if (k === 'ArrowLeft') dx = -st;
      else if (k === 'ArrowRight') dx = st;
      else if (k === 'ArrowUp') dy = st;
      else if (k === 'ArrowDown') dy = -st;
      else if (k === 'Home' || k === 'Delete' || k === 'Backspace') {
        // Reset; also keeps the app's "remove tool" shortcut from firing while the wheel is focused.
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reset();
        return;
      }
      else return;
      e.preventDefault();
      e.stopPropagation();
      var p = posOf(value), x = p.x + dx, y = p.y + dy, m = Math.sqrt(x * x + y * y);
      if (m > 1) { x /= m; y /= m; }
      keyPending = true;
      change(fromPos(x, y), false);
    });
    bag.on(pad, 'keyup', function (e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(pad, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });
    bag.on(window, 'resize', function () { if (pixelRatio() !== drawnRatio) paint(); });

    paint();
    return {
      el: root,
      /** Empty slot under the readout, e.g. for a compact "level" slider. */
      footer: foot,
      setValue: function (v) {
        if (drag) return;
        value = normWheel(v);
        paint();
      },
      getValue: function () { return { angle: value.angle, amount: value.amount }; },
      reset: reset,
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        hueField.destroy();
        amtField.destroy();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // curveEditor({ value: { master, r, g, b }, label?, onInput(v, { final }) }) + setHistogram(hist)
  // ---------------------------------------------------------------------------
  var CURVE_CH = ['master', 'r', 'g', 'b'];
  var CURVE_LABEL = { master: 'RGB', r: 'R', g: 'G', b: 'B' };
  var CURVE_COLOR = { master: '#ececec', r: '#ff5f57', g: '#43d17d', b: '#4f8dff' };
  var CURVE_GAP = 0.01; // minimum x distance between neighbouring points

  function sanitizePts(pts) {
    var E = engine();
    if (E && E.curves && typeof E.curves.sanitize === 'function') {
      return E.curves.sanitize(pts).map(function (p) { return [p[0], p[1]]; });
    }
    var out = [];
    (Array.isArray(pts) ? pts : []).forEach(function (p) {
      var x = p && (Array.isArray(p) ? p[0] : p.x), y = p && (Array.isArray(p) ? p[1] : p.y);
      if (isNum(x) && isNum(y)) out.push([clamp(x, 0, 1), clamp(y, -0.5, 1.5)]);
    });
    out.sort(function (a, b) { return a[0] - b[0]; });
    var dedup = [];
    out.forEach(function (p) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1][0] - p[0]) < 1e-4) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    });
    if (dedup.length === 0) return [[0, 0], [1, 1]];
    if (dedup.length === 1) return [[0, dedup[0][1]], [1, dedup[0][1]]];
    return dedup;
  }
  function curveFn(pts) {
    var E = engine();
    if (E && E.curves && typeof E.curves.build === 'function') {
      var sp = E.curves.build(pts);
      return function (x) { return E.curves.evaluate(sp, x); };
    }
    return function (x) { // linear fallback (engine missing)
      if (x <= pts[0][0]) return pts[0][1];
      for (var i = 1; i < pts.length; i++) {
        if (x <= pts[i][0]) { var t = (x - pts[i - 1][0]) / ((pts[i][0] - pts[i - 1][0]) || 1); return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t; }
      }
      return pts[pts.length - 1][1];
    };
  }
  function isIdentityPts(pts) {
    for (var i = 0; i < pts.length; i++) if (Math.abs(pts[i][0] - pts[i][1]) > 1e-4) return false;
    return true;
  }
  function normCurve(v) {
    var out = {};
    CURVE_CH.forEach(function (ch) {
      out[ch] = (v && Array.isArray(v[ch])) ? sanitizePts(v[ch]) : [[0, 0], [1, 1]];
    });
    return out;
  }

  function curveEditor(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var model = normCurve(o.value);
    var active = 'master', sel = -1, hover = -1, hist = null;
    var pending = false, keyPending = false, drag = null, destroyed = false;
    var W = 0, H = 0, ratio = 1, PAD = 8, fnCache = {};

    // --- DOM -----------------------------------------------------------------
    var root = el('div', { class: 'gx-w gx-curve' });
    var tabs = el('div', { class: 'gx-seg gx-curve-tabs', role: 'tablist', 'aria-label': 'Curve channel' });
    var tabBtn = {};
    CURVE_CH.forEach(function (ch) {
      var b = el('button', {
        type: 'button', class: 'gx-seg-btn gx-curve-tab', role: 'tab', 'aria-selected': 'false', tabindex: '-1',
        title: ch === 'master' ? 'Master curve (all channels)' : CURVE_LABEL[ch] + ' channel'
      });
      if (ch !== 'master') {
        var dot = el('span', { class: 'gx-dot', 'aria-hidden': 'true' });
        dot.style.background = CURVE_COLOR[ch];
        b.appendChild(dot);
      }
      b.appendChild(doc.createTextNode(CURVE_LABEL[ch]));
      bag.on(b, 'click', function () { setChannel(ch); });
      tabBtn[ch] = b;
      tabs.appendChild(b);
    });
    var resetBtn = el('button', { type: 'button', class: 'gx-icon-btn', title: 'Reset this channel (Alt-click: all channels)', 'aria-label': 'Reset curve channel' }, [icon('reset', 14)]);
    var canvas = el('canvas', { 'aria-hidden': 'true' });
    var box = el('div', {
      class: 'gx-curve-box', tabindex: '0', role: 'application', 'aria-roledescription': 'curve editor',
      'aria-label': (o.label || 'Curve') + '. Click to add a point, drag to move, drag off or double-click to remove. Arrow keys nudge the selected point, [ and ] select points, Delete removes.'
    }, [canvas]);
    var readout = el('span', { class: 'gx-curve-readout' });
    var hintEl = el('span', { class: 'gx-curve-hint', text: 'Click to add · drag off to remove' });
    appendAll(root, [
      el('div', { class: 'gx-curve-head' }, [tabs, resetBtn]),
      box,
      el('div', { class: 'gx-curve-foot' }, [readout, hintEl])
    ]);

    // --- geometry ------------------------------------------------------------
    function X(x) { return PAD + x * (W - 2 * PAD); }
    function Y(y) { return PAD + (1 - y) * (H - 2 * PAD); }
    function invX(px) { return (px - PAD) / Math.max(1, W - 2 * PAD); }
    function invY(py) { return 1 - (py - PAD) / Math.max(1, H - 2 * PAD); }
    function local(e) {
      var r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (W / (r.width || 1)), y: (e.clientY - r.top) * (H / (r.height || 1)) };
    }
    function measure() {
      var w = canvas.clientWidth, h = canvas.clientHeight, r = pixelRatio();
      if (w === W && h === H && r === ratio) return false;
      W = w; H = h; ratio = r;
      canvas.width = Math.max(1, Math.round(w * r));
      canvas.height = Math.max(1, Math.round(h * r));
      return true;
    }
    function pts() { return model[active]; }
    function removedIdx(ch) { return (drag && drag.removed && ch === active) ? drag.idx : -1; }
    function effective(ch) {
      var p = model[ch], skip = removedIdx(ch);
      if (skip < 0) return p;
      return p.filter(function (q, i) { return i !== skip; });
    }
    function fnFor(ch) {
      var e = effective(ch), key = JSON.stringify(e);
      if (!fnCache[ch] || fnCache[ch].key !== key) fnCache[ch] = { key: key, f: curveFn(e) };
      return fnCache[ch].f;
    }
    function hitTest(p) {
      var list = pts(), best = -1, bestD = 9.5 * 9.5;
      for (var i = 0; i < list.length; i++) {
        if (i === removedIdx(active)) continue;
        var dx = X(list[i][0]) - p.x, dy = Y(clamp(list[i][1], -0.02, 1.02)) - p.y, dd = dx * dx + dy * dy;
        if (dd <= bestD) { bestD = dd; best = i; }
      }
      return best;
    }

    // --- drawing -------------------------------------------------------------
    function draw() {
      measure();
      if (!(W > 0 && H > 0)) return;
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, W, H);
      var pw = W - 2 * PAD, ph = H - 2 * PAD, odd = (Math.round(ratio) % 2) ? 0.5 / ratio : 0, i, q;
      function crisp(v) { return Math.round(v * ratio) / ratio + odd; }
      ctx.fillStyle = '#0c0d0f';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#111216';
      ctx.fillRect(PAD, PAD, pw, ph);
      if (hist) drawHistogram(ctx);
      // grid (quarters) + frame
      ctx.lineWidth = 1 / ratio;
      ctx.strokeStyle = 'rgba(255,255,255,0.065)';
      ctx.beginPath();
      for (q = 1; q < 4; q++) {
        var gx = crisp(X(q / 4)), gy = crisp(Y(q / 4));
        ctx.moveTo(gx, PAD); ctx.lineTo(gx, PAD + ph);
        ctx.moveTo(PAD, gy); ctx.lineTo(PAD + pw, gy);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.11)';
      ctx.strokeRect(crisp(PAD), crisp(PAD), Math.round(pw * ratio) / ratio, Math.round(ph * ratio) / ratio);
      // identity diagonal
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath(); ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(1), Y(1)); ctx.stroke();
      ctx.restore();
      // other channels, faint
      for (i = 0; i < CURVE_CH.length; i++) {
        var ch = CURVE_CH[i];
        if (ch === active || isIdentityPts(model[ch])) continue;
        strokeCurve(ctx, ch, 0.36, 1);
      }
      // active channel
      strokeCurve(ctx, active, 1, 1.6);
      drawPoints(ctx);
    }
    function strokeCurve(ctx, ch, alpha, width) {
      var f = fnFor(ch), n = Math.max(48, Math.round((W - 2 * PAD) / 1.5));
      ctx.save();
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var x = i / n, px = X(x), py = Y(clamp(f(x), -0.03, 1.03));
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = CURVE_COLOR[ch];
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }
    function drawPoints(ctx) {
      var list = pts(), col = CURVE_COLOR[active], skip = removedIdx(active);
      for (var i = 0; i < list.length; i++) {
        if (i === skip) continue;
        var px = X(list[i][0]), py = Y(clamp(list[i][1], -0.02, 1.02)), big = (i === sel || i === hover);
        ctx.beginPath();
        ctx.arc(px, py, big ? 4.6 : 3.6, 0, TAU);
        ctx.fillStyle = i === sel ? col : '#111216';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = col;
        ctx.stroke();
      }
      if (drag && drag.removed && drag.ghost) {
        var gxp = clamp(drag.ghost.x, 6, W - 6), gyp = clamp(drag.ghost.y, 6, H - 6);
        ctx.beginPath();
        ctx.moveTo(gxp - 4, gyp - 4); ctx.lineTo(gxp + 4, gyp + 4);
        ctx.moveTo(gxp + 4, gyp - 4); ctx.lineTo(gxp - 4, gyp + 4);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,92,92,0.95)';
        ctx.stroke();
      }
    }
    function drawHistogram(ctx) {
      var n = hist.length, m = 0, i;
      for (i = 1; i < n - 1; i++) { var sm = (hist[i - 1] + 2 * hist[i] + hist[i + 1]) / 4; if (sm > m) m = sm; }
      if (!(m > 0)) for (i = 0; i < n; i++) m = Math.max(m, hist[i]);
      if (!(m > 0)) return;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      for (i = 0; i < n; i++) ctx.lineTo(X(i / (n - 1)), Y(Math.min(1, hist[i] / m) * 0.9));
      ctx.lineTo(X(1), Y(0));
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.075)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.stroke();
    }

    // --- state helpers -------------------------------------------------------
    function snapshot() {
      var out = {};
      CURVE_CH.forEach(function (ch) {
        out[ch] = effective(ch).map(function (p) { return [p[0], p[1]]; });
      });
      return out;
    }
    function emit(final) {
      pending = !final;
      paintTabs();
      onInput(snapshot(), { final: !!final });
    }
    function paintTabs() {
      CURVE_CH.forEach(function (ch) {
        var b = tabBtn[ch], on = ch === active;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        b.classList.toggle('is-on', on);
        b.classList.toggle('is-modified', !isIdentityPts(model[ch]));
      });
      var cur = model[active];
      resetBtn.disabled = isIdentityPts(cur) && cur.length === 2 && CURVE_CH.every(function (ch) { return isIdentityPts(model[ch]); });
    }
    function showReadout(pt) {
      readout.textContent = pt ? 'In ' + Math.round(clamp(pt[0], 0, 1) * 255) + '  →  Out ' + Math.round(pt[1] * 255) : '';
      hintEl.style.visibility = pt ? 'hidden' : '';
    }
    function setChannel(ch) {
      if (CURVE_CH.indexOf(ch) < 0 || ch === active || drag) return;
      active = ch;
      sel = -1;
      hover = -1;
      showReadout(null);
      paintTabs();
      draw();
    }
    function insertPoint(pt) {
      var list = pts(), i = 0;
      while (i < list.length && list[i][0] < pt[0]) i++;
      list.splice(i, 0, pt);
      return i;
    }

    // --- pointer -------------------------------------------------------------
    var gesture = pointerDrag(box, bag, {
      start: function (e) {
        measure();
        if (!(W > 0)) return false;
        focusQuiet(box);
        var p = local(e), list = pts(), hit = hitTest(p), added = false;
        if (hit < 0) {
          var x = clamp(invX(p.x), 0, 1), y = clamp(invY(p.y), 0, 1);
          if (x <= list[0][0] || x >= list[list.length - 1][0]) return false; // outside the end points
          for (var i = 0; i < list.length; i++) if (Math.abs(list[i][0] - x) < CURVE_GAP) { hit = i; break; }
          if (hit < 0) {
            var yc = fnFor(active)(x);
            if (Math.abs(Y(yc) - p.y) <= 12) y = clamp(yc, 0, 1); // on the curve: no visual jump
            hit = insertPoint([round4(x), round4(y)]);
            added = true;
          }
        }
        sel = hit;
        drag = { idx: hit, offX: p.x - X(list[hit][0]), offY: p.y - Y(list[hit][1]), removed: false, ghost: null };
        if (added) { drag.offX = 0; emit(false); }
        showReadout(list[hit]);
        draw();
        return true;
      },
      move: function (e) {
        var d = drag;
        if (!d) return;
        var p = local(e), list = pts(), i = d.idx, n = list.length;
        var interior = i > 0 && i < n - 1, far = Math.max(26, W * 0.12);
        var outside = p.x < -far || p.x > W + far || p.y < -far || p.y > H + far;
        if (outside && interior && n > 2) {
          d.ghost = p;
          if (!d.removed) { d.removed = true; box.classList.add('is-removing'); showReadout(null); emit(false); }
          draw();
          return;
        }
        var restored = false;
        if (d.removed) { d.removed = false; d.ghost = null; restored = true; box.classList.remove('is-removing'); }
        var nx = list[i][0], ny = round4(clamp(invY(p.y - d.offY), 0, 1));
        if (interior) nx = round4(clamp(invX(p.x - d.offX), list[i - 1][0] + CURVE_GAP, list[i + 1][0] - CURVE_GAP));
        if (restored || nx !== list[i][0] || ny !== list[i][1]) {
          list[i] = [nx, ny];
          emit(false);
        }
        showReadout(list[i]);
        draw();
      },
      end: function () {
        var d = drag;
        drag = null;
        box.classList.remove('is-removing');
        if (d && d.removed) {
          pts().splice(d.idx, 1);
          sel = -1;
          hover = -1;
          showReadout(null);
        }
        if (pending && !destroyed) emit(true);
        draw();
      }
    });
    bag.on(box, 'pointermove', function (e) {
      if (drag) return;
      var p = local(e), h = hitTest(p);
      if (h !== hover) { hover = h; box.classList.toggle('is-over-point', h >= 0); draw(); }
      if (h >= 0) showReadout(pts()[h]);
      else {
        var x = clamp(invX(p.x), 0, 1);
        showReadout([x, fnFor(active)(x)]);
      }
    });
    bag.on(box, 'pointerleave', function () {
      if (drag) return;
      if (hover !== -1) { hover = -1; box.classList.remove('is-over-point'); draw(); }
      showReadout(sel >= 0 && pts()[sel] ? pts()[sel] : null);
    });
    bag.on(box, 'dblclick', function (e) {
      if (drag) return;
      var i = hitTest(local(e)), list = pts();
      if (i < 0) return;
      e.preventDefault();
      if (i > 0 && i < list.length - 1) {
        if (list.length > 2) { list.splice(i, 1); sel = -1; hover = -1; showReadout(null); emit(true); }
      } else if (list[i][1] !== list[i][0]) {
        list[i] = [list[i][0], list[i][0]]; // end point back onto the diagonal
        emit(true);
      }
      draw();
    });

    // --- keyboard ------------------------------------------------------------
    bag.on(box, 'keydown', function (e) {
      var k = e.key, list = pts(), n = list.length;
      if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight') {
        if (sel < 0 || sel >= n) sel = n > 2 ? 1 : 0;
        var d = (e.shiftKey ? 10 : 1) / 255, i = sel, x = list[i][0], y = list[i][1];
        if (k === 'ArrowUp') y = clamp(y + d, 0, 1);
        else if (k === 'ArrowDown') y = clamp(y - d, 0, 1);
        else if (i > 0 && i < n - 1) x = clamp(x + (k === 'ArrowRight' ? d : -d), list[i - 1][0] + CURVE_GAP, list[i + 1][0] - CURVE_GAP);
        x = round4(x);
        y = round4(y);
        if (x !== list[i][0] || y !== list[i][1]) { list[i] = [x, y]; keyPending = true; emit(false); }
        showReadout(list[i]);
      } else if (k === 'Delete' || k === 'Backspace') {
        // Always consumed so a stray Delete never removes the whole tool.
        if (sel > 0 && sel < n - 1 && n > 2) { list.splice(sel, 1); sel = -1; showReadout(null); emit(true); }
      } else if (k === '[' || k === ']') {
        if (n) sel = sel < 0 ? (k === ']' ? 0 : n - 1) : (sel + (k === ']' ? 1 : -1) + n) % n;
        showReadout(list[sel]);
      } else if (k === 'Escape' && sel >= 0) {
        sel = -1;
        showReadout(null);
      } else return;
      e.preventDefault();
      e.stopPropagation();
      draw();
    });
    bag.on(box, 'keyup', function (e) {
      if (keyPending && /^Arrow/.test(e.key)) { keyPending = false; if (pending) emit(true); }
    });
    bag.on(box, 'blur', function () { if (keyPending) { keyPending = false; if (pending) emit(true); } });
    bag.on(tabs, 'keydown', function (e) {
      var i = CURVE_CH.indexOf(active), n = CURVE_CH.length;
      if (e.key === 'ArrowRight') i = (i + 1) % n;
      else if (e.key === 'ArrowLeft') i = (i - 1 + n) % n;
      else return;
      e.preventDefault();
      e.stopPropagation();
      setChannel(CURVE_CH[i]);
      focusQuiet(tabBtn[CURVE_CH[i]]);
    });
    bag.on(resetBtn, 'click', function (e) {
      if (drag) return;
      var changed = false;
      (e.altKey || e.shiftKey ? CURVE_CH : [active]).forEach(function (ch) {
        if (!isIdentityPts(model[ch]) || model[ch].length !== 2) { model[ch] = [[0, 0], [1, 1]]; changed = true; }
      });
      if (changed) { sel = -1; hover = -1; showReadout(null); emit(true); draw(); }
    });

    var stopObserve = observeSize(box, function () { if (measure()) draw(); });
    bag.add(stopObserve);
    paintTabs();
    draw();
    return {
      el: root,
      setValue: function (v) {
        if (drag) return;
        model = normCurve(v);
        if (sel >= model[active].length) sel = -1;
        hover = -1;
        paintTabs();
        draw();
      },
      getValue: snapshot,
      /** Luma histogram backdrop: any array-like of bin counts (256 bins), or null to clear. */
      setHistogram: function (h) {
        if (h && h.length > 1) {
          hist = new Float64Array(h.length);
          for (var i = 0; i < h.length; i++) hist[i] = +h[i] || 0;
        } else hist = null;
        draw();
      },
      setChannel: setChannel,
      getChannel: function () { return active; },
      redraw: function () { measure(); draw(); },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        gesture.cancel();
        bag.clear();
        detach(root);
      }
    };
  }

  // ---------------------------------------------------------------------------
  // pointField({ label, value: { x, y }, hint, onInput(v, { final }) })
  // Two compact percent fields (normalized image coords; the viewer drags on-canvas).
  // ---------------------------------------------------------------------------
  function normPoint(v) {
    v = v || {};
    return { x: clamp(isNum(v.x) ? v.x : 0.5, -0.5, 1.5), y: clamp(isNum(v.y) ? v.y : 0.5, -0.5, 1.5) };
  }

  function pointField(o) {
    ensureStyles();
    o = o || {};
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = normPoint(o.value);
    var pending = false;
    var id = uid('pt');
    var label = el('span', { class: 'gx-label', id: id + '-label', text: o.label || '', title: o.hint || null });
    var xl = el('span', { class: 'gx-axis', text: 'X' }), yl = el('span', { class: 'gx-axis', text: 'Y' });
    function set(nv, final) {
      if (nv.x !== value.x || nv.y !== value.y) {
        value = nv;
        pending = !final;
        onInput({ x: value.x, y: value.y }, { final: !!final });
      } else if (final && pending) {
        pending = false;
        onInput({ x: value.x, y: value.y }, { final: true });
      }
    }
    var fx = numberField({
      value: value.x, min: -0.5, max: 1.5, step: 0.001, scale: 100, decimals: 1, unit: '%', scrub: xl,
      ariaLabel: (o.label || 'Point') + ' X (percent of width)',
      onChange: function (v, info) { set({ x: v, y: value.y }, info.final); }
    });
    var fy = numberField({
      value: value.y, min: -0.5, max: 1.5, step: 0.001, scale: 100, decimals: 1, unit: '%', scrub: yl,
      ariaLabel: (o.label || 'Point') + ' Y (percent of height)',
      onChange: function (v, info) { set({ x: value.x, y: v }, info.final); }
    });
    var root = el('div', { class: 'gx-w gx-point' }, [
      label,
      el('span', { class: 'gx-point-fields' }, [
        el('span', { class: 'gx-pf' }, [xl, fx.el]),
        el('span', { class: 'gx-pf' }, [yl, fy.el])
      ])
    ]);
    return {
      el: root,
      setValue: function (v) { value = normPoint(v); fx.setValue(value.x); fy.setValue(value.y); },
      getValue: function () { return { x: value.x, y: value.y }; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { onInput = noop; fx.destroy(); fy.destroy(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // lutField({ label, value, hint, toolId, onInput(valueOrNull, { final, name?, title? }) })
  // Shows what a `lut` param holds (ChimeraFX.lutLibrary.describe: a built-in, a loaded
  // .cube, a built-in from a newer version…). "Browse…" opens the built-in LUT browser
  // (UI.luts.open, looked up at call time; with `toolId` it edits that tool itself, one
  // undo step per browsing session; without, picks come through onInput). "Load .cube…"
  // goes through UI.host.openFile (a native file input when no host is available; drag &
  // drop works too), "Export…" saves the LUT as a .cube file (built-ins at 33 or 65
  // points) and × clears it. lutField.describe / cubeFile / fromText are its pure helpers.
  // ---------------------------------------------------------------------------
  var MAX_CUBE = 129;

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read the file.')); };
      fr.readAsText(file);
    });
  }
  /** Fallback picker when UI.host is not loaded. Resolves { name, text } (never resolves on cancel). */
  function pickLocalFile(accept) {
    return new Promise(function (resolve, reject) {
      var input = el('input', { type: 'file', accept: accept });
      input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;';
      doc.body.appendChild(input);
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        detach(input);
        if (!f) { resolve(null); return; }
        readFileText(f).then(function (text) { resolve({ name: f.name, text: text }); }, reject);
      });
      input.addEventListener('cancel', function () { detach(input); resolve(null); });
      input.click();
    });
  }
  function baseName(name) { return String(name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''); }
  function describeLut(v) {
    var n = v && v.size | 0;
    if (!n) return '';
    return v.kind === '1d' ? '1D · ' + n + ' entries' : '3D · ' + n + '³';
  }
  /** A file name stem from a LUT's name (characters that file systems refuse become spaces). */
  function lutFileStem(s) { return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'LUT'; }
  /** Fallback download when UI.host is not loaded (the widget gallery). */
  function saveLocalFile(name, text) {
    var url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    var a = el('a', { href: url, download: name, rel: 'noopener' });
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); detach(a); }, 60000);
    return Promise.resolve(true);
  }

  /**
   * What the LUT field shows for a `lut` param value: { state, entry, title, name, tag,
   * meta, danger, exportable, sizes }. state comes from ChimeraFX.lutLibrary.describe
   * ('none' 'builtin' 'newer' 'fallback' 'missing' 'custom'); sizes are the .cube sizes it
   * exports at ([33, 65] for built-ins; null: a loaded cube keeps its own size).
   */
  function lutDescribe(value) {
    var E = engine(), L = E && E.lutLibrary;
    var d = L && typeof L.describe === 'function' ? L.describe(value)
      : { state: value ? 'custom' : 'none', entry: null, title: value && typeof value.title === 'string' ? value.title : '' };
    var out = { state: d.state, entry: d.entry || null, title: d.title || '', name: '', tag: '', meta: '', danger: false, exportable: false, sizes: null };
    switch (d.state) {
      case 'none':
        out.name = 'No LUT';
        out.meta = 'Pick a built-in LUT or load a .cube file';
        break;
      case 'builtin':
      case 'newer':
        out.name = d.entry.name + (d.state === 'newer' ? ' (needs update)' : '');
        out.tag = d.entry.category;
        out.meta = d.state === 'newer' ? 'Saved by a newer version of ChimeraFX; this version is shown' : 'Built-in';
        out.exportable = true;
        out.sizes = [33, 65];
        break;
      case 'fallback':
        out.name = out.title;
        out.tag = 'Built-in';
        out.meta = 'Not in this version: using the copy saved with the look';
        out.exportable = true;
        break;
      case 'missing':
        out.name = 'Missing LUT: ' + out.title;
        out.meta = 'This version of ChimeraFX doesn’t have it. Pick another LUT.';
        out.danger = true;
        break;
      default: { // 'custom': a loaded .cube
        var size = describeLut(value);
        out.name = out.title || (size ? 'Untitled LUT' : 'Unreadable LUT');
        out.meta = size || 'This LUT can’t be read';
        out.exportable = !!size;
      }
    }
    return out;
  }

  /**
   * The .cube file of a `lut` value: { name, text, size }. Built-ins are baked at `size`
   * (33 or 65 points, ChimeraFX.lutLibrary.toCubeText); a loaded cube (or the copy that a
   * built-in from a newer version carries) is written as it is. Null when there is nothing
   * to export.
   */
  function lutCubeFile(value, size) {
    var E = engine();
    if (!E || !E.lut) return null;
    var d = lutDescribe(value);
    if (d.sizes && E.lutLibrary) {
      var n = size === 65 ? 65 : 33;
      var text = E.lutLibrary.toCubeText(value, n);
      return text ? { name: lutFileStem(d.entry.name) + '_' + n + '.cube', text: text, size: n } : null;
    }
    if (!d.exportable) return null;
    var cube = E.lut.unpackCube(value);
    var k = cube ? cube.size | 0 : 0;
    if (!k || !cube.data || cube.data.length < (cube.kind === '1d' ? k * 3 : k * k * k * 3)) return null;
    if (!cube.title) cube.title = d.title || 'Untitled LUT';
    return { name: lutFileStem(d.title || cube.title) + '.cube', text: E.lut.serializeCube(cube), size: k };
  }

  /**
   * Parses .cube text into the value the field stores: { value, title }. Packed with range
   * 'auto', so values outside [0, 1] (log-to-log or HDR cubes) survive. Throws with a
   * readable message (lower case: it follows "Couldn’t load …: ").
   */
  function lutFromText(text, name) {
    var E = engine();
    if (!E || !E.lut || typeof E.lut.parseCube !== 'function') throw new Error('LUT support is unavailable (engine not loaded).');
    if (typeof text !== 'string' || !text.trim()) throw new Error('the file is empty.');
    var cube = E.lut.parseCube(text);
    if (!cube || !cube.data || !cube.data.length) throw new Error('no LUT data found.');
    if (cube.kind !== '1d' && cube.size > MAX_CUBE) throw new Error('LUT_3D_SIZE ' + cube.size + ' is too large (max ' + MAX_CUBE + ').');
    var i, sh = cube.shaper && cube.shaper.data ? cube.shaper.data : [];
    for (i = 0; i < cube.data.length; i++) if (!isFinite(cube.data[i])) throw new Error('the file contains invalid numbers.');
    for (i = 0; i < sh.length; i++) if (!isFinite(sh[i])) throw new Error('the file contains invalid numbers.');
    if (!cube.title) cube.title = baseName(name) || 'Untitled LUT';
    return { value: E.lut.packCube(cube, { range: 'auto' }), title: cube.title };
  }

  function lutField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = o.value || null;
    var toolId = o.toolId || null;
    var busy = false, destroyed = false;
    function luts() { return UI.luts && typeof UI.luts.open === 'function' ? UI.luts : null; }
    function appIcon(name, size) { return UI.dom && typeof UI.dom.icon === 'function' ? UI.dom.icon(name, size) : null; }

    var label = el('span', { class: 'gx-label', text: o.label || '', title: o.hint || null });
    var thumbBox = el('span', { class: 'lut-field-thumb', 'aria-hidden': 'true' });
    var thumbCanvas = null;
    var nameEl = el('span', { class: 'gx-lut-name' });
    var tagEl = el('span', { class: 'lut-tag' });
    var metaEl = el('span', { class: 'gx-lut-meta' });
    var browseBtn = luts() ? el('button', { type: 'button', class: 'gx-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Browse the built-in LUTs, previewed on your image' }, [el('span', { text: 'Browse…' })]) : null;
    var loadBtn = el('button', { type: 'button', class: 'gx-btn', title: 'Load a 3D or 1D .cube LUT (or drop one here)' }, [el('span', { text: 'Load .cube…' })]);
    var exportBtn = el('button', { type: 'button', class: 'gx-btn', title: 'Save this LUT as a .cube file for other apps' }, [el('span', { text: 'Export…' })]);
    var clearBtn = el('button', { type: 'button', class: 'gx-icon-btn', title: 'Clear LUT', 'aria-label': 'Clear LUT' }, [icon('close', 14)]);
    var err = el('div', { class: 'gx-lut-error', role: 'status', 'aria-live': 'polite' });
    // Camera log conversions: "…first in Subject" with a Move button (UI.luts follows the tool).
    var hint = toolId && luts() && typeof UI.luts.cameraHint === 'function'
      ? UI.luts.cameraHint({ toolId: toolId, onMoved: function () { if (!destroyed) focusQuiet(browseBtn || loadBtn); } }) : null;
    var root = el('div', { class: 'gx-w gx-lut' }, [
      label,
      el('div', { class: 'gx-lut-row' }, [thumbBox, el('div', { class: 'gx-lut-info' }, [el('span', { class: 'lut-field-title' }, [nameEl, tagEl]), metaEl])]),
      el('div', { class: 'gx-lut-row lut-field-actions' }, [browseBtn, loadBtn, el('span', { class: 'lut-field-gap' }), exportBtn, clearBtn]),
      hint ? hint.el : null,
      err
    ]);

    /** A built-in shows its thumbnail on the current image (UI.luts); anything else the LUT glyph. */
    function paintThumb(d) {
      var L = luts();
      if (d.entry && L && typeof L.thumbInto === 'function') {
        if (!thumbCanvas) thumbCanvas = el('canvas', { width: 16, height: 9 });
        if (thumbCanvas.parentNode !== thumbBox) { while (thumbBox.firstChild) thumbBox.removeChild(thumbBox.firstChild); thumbBox.appendChild(thumbCanvas); }
        L.thumbInto(thumbCanvas, d.entry);
      } else if (!thumbBox.firstChild || thumbBox.firstChild === thumbCanvas) {
        while (thumbBox.firstChild) thumbBox.removeChild(thumbBox.firstChild);
        var ic = appIcon('lut', 16);
        if (ic) thumbBox.appendChild(ic);
      }
      thumbBox.classList.toggle('has-thumb', !!(d.entry && L));
    }
    function paint() {
      var d = lutDescribe(value);
      root.classList.toggle('is-empty', d.state === 'none');
      root.classList.toggle('is-missing', d.danger);
      nameEl.textContent = d.name;
      nameEl.title = d.state === 'none' ? '' : d.name;
      tagEl.textContent = d.tag;
      tagEl.hidden = !d.tag;
      metaEl.textContent = d.meta;
      exportBtn.disabled = !d.exportable;
      exportBtn.setAttribute('aria-haspopup', d.sizes ? 'menu' : 'false');
      clearBtn.disabled = d.state === 'none';
      paintThumb(d);
      if (hint) hint.update();
    }
    function showError(e, name) {
      var msg = e && e.message ? e.message : String(e || 'Unknown error');
      msg = msg.replace(/^\.cube:\s*/i, '');
      err.textContent = (name ? 'Couldn’t load “' + name + '”: ' : '') + msg.charAt(0).toUpperCase() + msg.slice(1);
      root.classList.add('has-error');
    }
    function clearError() { err.textContent = ''; root.classList.remove('has-error'); }
    function setBusy(b) { busy = b; loadBtn.classList.toggle('is-busy', b); loadBtn.setAttribute('aria-busy', b ? 'true' : 'false'); }

    /** Parses and stores a .cube; throws with a readable message on bad input. */
    function accept(name, text) {
      var res = lutFromText(text, name);
      value = res.value;
      clearError();
      paint();
      onInput(res.value, { final: true, name: name || '', title: res.title });
    }
    function decode(res) {
      if (typeof res.text === 'string') return res.text;
      if (res.bytes && typeof window.TextDecoder === 'function') return new window.TextDecoder().decode(res.bytes);
      return '';
    }
    function load() {
      if (busy || destroyed) return;
      var host = UI.host, p;
      try {
        if (host && typeof host.openFile === 'function') { p = host.openFile({ accept: ['.cube'], binary: false }); setBusy(true); }
        else p = pickLocalFile('.cube');
      } catch (e) { showError(e); return; }
      Promise.resolve(p).then(function (res) {
        if (destroyed) return;
        setBusy(false);
        if (!res) return; // cancelled
        try { accept(res.name, decode(res)); } catch (e) { showError(e, res.name); }
      }, function (e) {
        if (destroyed) return;
        setBusy(false);
        showError(e);
      });
    }

    function exportCube(size) {
      var file;
      try { file = lutCubeFile(value, size); } catch (e) { showError(e); return; }
      if (!file) { showError(new Error('this LUT can’t be exported as a .cube file.')); return; }
      clearError();
      var host = UI.host, p;
      try {
        p = host && typeof host.saveFile === 'function' ? host.saveFile({ name: file.name, text: file.text, mime: 'text/plain' }) : saveLocalFile(file.name, file.text);
      } catch (e) { showError(e); return; }
      Promise.resolve(p).then(function (ok) {
        if (ok && UI.dom && typeof UI.dom.toast === 'function') UI.dom.toast('Exported ' + file.name, { kind: 'ok' });
      }, function (e) { if (!destroyed) showError(e); });
    }

    if (browseBtn) {
      bag.on(browseBtn, 'click', function () {
        var L = luts();
        if (!L || destroyed) return;
        clearError();
        L.open({
          anchor: browseBtn, value: value, toolId: toolId,
          onPick: function (v, info) {
            if (destroyed) return;
            value = v || null;
            paint();
            // With a tool, UI.luts edited it already (one undo step for the whole session).
            if (!(info && info.applied)) onInput(value, { final: !!(info && info.final), name: '', title: value && value.title ? value.title : '' });
          }
        });
      });
    }
    bag.on(loadBtn, 'click', load);
    bag.on(exportBtn, 'click', function () {
      var d = lutDescribe(value);
      if (!d.exportable) return;
      var D = UI.dom;
      if (!d.sizes || !D || typeof D.menu !== 'function') { exportCube(33); return; }
      // Called inside the click, so a browser download keeps its user activation.
      D.menu(exportBtn, [
        { label: 'Export .cube (33)…', icon: 'download', hint: 'Most apps', onSelect: function () { exportCube(33); } },
        { label: 'Export .cube (65)…', icon: 'download', hint: 'Finer', title: 'Finer steps, a bigger file. Some video apps read at most 64 points: use 33 there.', onSelect: function () { exportCube(65); } }
      ], { align: 'right' });
    });
    bag.on(clearBtn, 'click', function () {
      if (!value) return;
      value = null;
      clearError();
      paint();
      onInput(null, { final: true });
    });
    function hasFiles(e) {
      var t = e.dataTransfer && e.dataTransfer.types;
      if (!t) return false;
      for (var i = 0; i < t.length; i++) if (t[i] === 'Files') return true;
      return false;
    }
    bag.on(root, 'dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      root.classList.add('is-dragover');
    });
    bag.on(root, 'dragleave', function (e) {
      if (!e.relatedTarget || !root.contains(e.relatedTarget)) root.classList.remove('is-dragover');
    });
    bag.on(root, 'drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation(); // keep the app's "drop an image" handler out of it
      root.classList.remove('is-dragover');
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (!/\.cube$/i.test(f.name)) { showError(new Error('drop a .cube file.'), f.name); return; }
      readFileText(f).then(function (text) {
        if (destroyed) return;
        try { accept(f.name, text); } catch (er) { showError(er, f.name); }
      }, function (er) { if (!destroyed) showError(er, f.name); });
    });

    paint();
    return {
      el: root,
      setValue: function (v) { value = v || null; clearError(); paint(); },
      getValue: function () { return value; },
      open: load,
      browse: function () { if (browseBtn) browseBtn.click(); },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () {
        destroyed = true;
        onInput = noop;
        var L = luts();
        if (L && browseBtn && browseBtn.getAttribute('aria-expanded') === 'true' && typeof L.close === 'function') L.close();
        if (hint) hint.destroy();
        bag.clear();
        detach(root);
      }
    };
  }
  // Pure helpers (no DOM), for the app and tests: UI.widgets.lutField.describe(value) etc.
  lutField.describe = lutDescribe;
  lutField.cubeFile = lutCubeFile;
  lutField.fromText = lutFromText;

  // ---------------------------------------------------------------------------
  // textField({ label, value, hint, placeholder, onInput(str, { final }) })
  // ---------------------------------------------------------------------------
  function textField(o) {
    ensureStyles();
    o = o || {};
    var bag = new Bag();
    var onInput = typeof o.onInput === 'function' ? o.onInput : noop;
    var value = o.value === undefined || o.value === null ? '' : String(o.value);
    var focusValue = value, pending = false;
    var id = uid('tx');
    var label = el('label', { class: 'gx-label', for: id, text: o.label || '', title: o.hint || null });
    var input = el('input', {
      class: 'gx-textin', id: id, type: 'text', spellcheck: 'false', autocomplete: 'off',
      placeholder: o.placeholder || null, maxlength: o.maxLength || null
    });
    input.value = value;
    var root = el('div', { class: 'gx-w gx-text' }, [label, input]);

    bag.on(input, 'focus', function () { focusValue = value; });
    bag.on(input, 'input', function () { value = input.value; pending = true; onInput(value, { final: false }); });
    bag.on(input, 'blur', function () { if (pending) { pending = false; onInput(value, { final: true }); } });
    bag.on(input, 'keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        if (input.value !== focusValue) { input.value = value = focusValue; pending = true; }
        input.blur();
      }
      if (!e.metaKey && !e.ctrlKey && e.key !== 'Tab') e.stopPropagation();
    });

    return {
      el: root,
      input: input,
      setValue: function (v) {
        value = v === undefined || v === null ? '' : String(v);
        if (doc.activeElement !== input) input.value = value;
      },
      getValue: function () { return value; },
      setDisabled: function (d) { setDisabled(root, d); },
      destroy: function () { onInput = noop; bag.clear(); detach(root); }
    };
  }

  // ---------------------------------------------------------------------------
  // CSS — keep identical to the "widgets" section of ui/widgets.css.
  // ---------------------------------------------------------------------------
  var CSS = /*gx-css:begin*/`
:root {
  --gx-widgets-css: 1;
  --gx-bg: #1b1e21;
  --gx-panel: #1b1e21;
  --gx-field: #15181a;
  --gx-raised: #262a2f;
  --gx-border: #30353a;
  --gx-border-soft: #292d32;
  --gx-border-hi: #383e45;
  --gx-text: #dadde0;
  --gx-label: #b5babf;
  --gx-muted: #8f969d;
  --gx-faint: #636a71;
  --gx-accent: #ff964f;
  --gx-accent-hi: #ff964f;
  --gx-accent-dim: rgba(255, 150, 79, 0.16);
  --gx-teal: #ff964f;
  --gx-danger: #e36b67;
  --gx-btn: #2a2f34;
  --gx-btn-hi: #31373d;
  --gx-focus: #a5806b;
  --gx-bevel: rgba(255, 255, 255, 0.05);
  --gx-fill: #a3a8ad;
  --gx-knob: linear-gradient(180deg, #f2f4f5, #c3c8cc);
  --gx-knob-off: linear-gradient(180deg, #9aa0a6, #6d7379);
  --gx-ease: cubic-bezier(0.2, 0.7, 0.2, 1);
  --gx-mono: ui-monospace, "SF Mono", "Cascadia Mono", Consolas, Menlo, monospace;
}
.gx-w { box-sizing: border-box; color: var(--gx-text); font-size: 12px; line-height: 1.35; -webkit-user-select: none; user-select: none; -webkit-tap-highlight-color: transparent; }
.gx-w *, .gx-w *::before, .gx-w *::after { box-sizing: border-box; }
.gx-w button, .gx-w input, .gx-w select { margin: 0; font: inherit; color: inherit; letter-spacing: inherit; }
.gx-w input { -webkit-user-select: text; user-select: text; }
.gx-w .gx-icon { display: block; flex: none; }
.gx-w.gx-disabled { opacity: 0.45; pointer-events: none; }
.gx-w .gx-label { min-width: 0; overflow: hidden; color: var(--gx-label); font-size: 11.5px; white-space: nowrap; text-overflow: ellipsis; transition: color 0.12s; }
.gx-w .gx-label:empty { display: none; }

/* slider: a recessed rail, a flat silver fill (it can grow either way from 0), a silver knob */
.gx-slider { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "label value" "track track"; align-items: center; column-gap: 8px; padding: 2px 0 1px; }
.gx-slider > .gx-label { grid-area: label; cursor: default; }
.gx-slider > .gx-numwrap { grid-area: value; }
.gx-slider > .gx-track { grid-area: track; }
.gx-slider:hover > .gx-label, .gx-slider.is-active > .gx-label { color: var(--gx-text); }
.gx-slider.gx-modified > .gx-label::before { content: ""; display: inline-block; width: 4px; height: 4px; margin: 0 5px 2px 0; border-radius: 50%; background: var(--gx-accent); vertical-align: middle; }
.gx-slider.gx-compact { grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "label track value"; padding: 0; }
.gx-slider.gx-compact > .gx-label { max-width: 76px; font-size: 11px; }
.gx-slider.gx-has-acc { grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: "label acc value" "track track track"; }
.gx-slider > .gx-acc { grid-area: acc; display: inline-flex; align-items: center; gap: 6px; }
.gx-w .gx-track { position: relative; height: 18px; outline: none; cursor: pointer; touch-action: none; }
.gx-w .gx-rail { position: absolute; left: 6px; right: 6px; top: 50%; height: 4px; margin-top: -2px; border-radius: 2px; background: var(--gx-field); box-shadow: inset 0 0 0 1px var(--gx-border-soft); transition: box-shadow 0.12s; }
.gx-w .gx-track:hover .gx-rail { box-shadow: inset 0 0 0 1px var(--gx-border); }
.gx-w .gx-track-inner { position: absolute; top: 0; bottom: 0; left: 6px; right: 6px; pointer-events: none; }
.gx-w .gx-fill { position: absolute; top: 50%; height: 4px; margin-top: -2px; border-radius: 2px; background: var(--gx-fill); }
.gx-w .gx-tick { position: absolute; top: 50%; width: 1px; height: 9px; margin: -4.5px 0 0 -0.5px; border-radius: 1px; background: #4a5057; }
.gx-w .gx-thumb { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; background: var(--gx-knob); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 1px 2px rgba(0, 0, 0, 0.5); transition: transform 0.12s var(--gx-ease), box-shadow 0.12s; }
.gx-w .gx-track:hover .gx-thumb { transform: scale(1.1); }
.gx-w .gx-track.is-dragging .gx-thumb { transform: scale(1.2); }
.gx-w .gx-track:focus-visible .gx-thumb { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 0 0 3px var(--gx-accent); }
.gx-has-gradient .gx-rail { left: 6px; right: 6px; height: 8px; margin-top: -4px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.45); }
.gx-has-gradient .gx-track:hover .gx-rail { box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.45); }
.gx-has-gradient .gx-fill { display: none; }
.gx-has-gradient .gx-thumb, .gx-has-gradient .gx-track:hover .gx-thumb, .gx-has-gradient .gx-track.is-dragging .gx-thumb { background: transparent; box-shadow: 0 0 0 2px #fff, 0 0 0 3px rgba(0, 0, 0, 0.55), 0 1px 4px rgba(0, 0, 0, 0.5); }
.gx-has-gradient .gx-track:focus-visible .gx-thumb { box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--gx-accent); }
.gx-w .gx-thumb.gx-pulse { animation: gx-pulse 0.32s var(--gx-ease); }
@keyframes gx-pulse { 0% { transform: scale(1.55); } 100% { transform: scale(1); } }

/* number field */
.gx-w .gx-numwrap { display: inline-flex; align-items: baseline; justify-content: flex-end; min-width: 0; white-space: nowrap; }
.gx-w .gx-num { width: 5ch; height: 20px; padding: 0 3px; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-text); font-size: 11.5px; font-variant-numeric: tabular-nums; text-align: right; cursor: text; transition: border-color 0.12s, background-color 0.12s, box-shadow 0.12s, color 0.12s; }
.gx-w .gx-num:hover { border-color: var(--gx-border); background: var(--gx-field); }
.gx-w .gx-num:focus { border-color: var(--gx-focus); background: var(--gx-field); box-shadow: 0 0 0 2px var(--gx-accent-dim); color: var(--gx-text); }
.gx-w .gx-num.is-invalid { border-color: var(--gx-danger); color: var(--gx-danger); }
.gx-w .gx-numwrap.is-muted .gx-num { color: var(--gx-faint); }
.gx-slider.is-active .gx-num { color: var(--gx-accent-hi); }
.gx-w .gx-unit { margin-left: 1px; color: var(--gx-muted); font-size: 10.5px; }
.gx-w .gx-unit.is-word { margin-left: 3px; }
.gx-w .gx-axis { margin-right: 1px; color: var(--gx-faint); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; transition: color 0.12s; }
.gx-w .gx-axis:hover { color: var(--gx-accent); }
.gx-w .gx-scrub { cursor: ew-resize; touch-action: none; }
.gx-w .gx-pf { display: inline-flex; align-items: baseline; }

/* toggle: Chimera's switch (recessed track, silver knob, orange when on) */
.gx-toggle { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 24px; }
.gx-toggle > .gx-label { flex: 1 1 auto; cursor: pointer; }
.gx-toggle:hover > .gx-label { color: var(--gx-text); }
.gx-w .gx-switch { position: relative; flex: none; width: 30px; height: 18px; padding: 0; border: 1px solid var(--gx-border); border-radius: 9px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.5); cursor: pointer; transition: background-color 0.2s, border-color 0.2s, box-shadow 0.2s; }
.gx-w .gx-switch:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-switch-knob { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--gx-knob-off); transition: transform 0.2s ease; }
.gx-w .gx-switch[aria-checked="true"] { border-color: rgba(255, 150, 79, 0.55); background: rgba(255, 150, 79, 0.22); }
.gx-w .gx-switch[aria-checked="true"] .gx-switch-knob { transform: translateX(12px); background: var(--gx-knob); }
.gx-w .gx-switch:focus-visible { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 4px var(--gx-accent); }

/* choice */
.gx-choice { display: flex; flex-direction: column; gap: 4px; padding: 2px 0; }
.gx-w .gx-seg { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--gx-border-soft); border-radius: 8px; background: var(--gx-field); }
.gx-w .gx-seg-btn { flex: 1 1 0; min-width: 0; height: 20px; padding: 0 6px; overflow: hidden; border: 0; border-radius: 6px; outline: none; background: transparent; color: var(--gx-muted); font-size: 11px; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; transition: background-color 0.12s, color 0.12s, box-shadow 0.12s; }
.gx-w .gx-seg-btn:hover { color: var(--gx-text); }
.gx-w .gx-seg-btn.is-on { background: var(--gx-raised); color: var(--gx-text); box-shadow: inset 0 1px 0 var(--gx-bevel), 0 1px 2px rgba(0, 0, 0, 0.5); }
.gx-w .gx-seg-btn:focus-visible { box-shadow: inset 0 0 0 2px rgba(255, 150, 79, 0.7); }
.gx-w .gx-select-wrap { position: relative; }
.gx-w .gx-select { display: block; width: 100%; height: 24px; padding: 0 26px 0 8px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-size: 11.5px; -webkit-appearance: none; -moz-appearance: none; appearance: none; cursor: pointer; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-select:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-select:focus-visible { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-select option { background: #22262a; color: var(--gx-text); }
.gx-w .gx-select-wrap > .gx-icon { position: absolute; right: 7px; top: 50%; margin-top: -7px; color: var(--gx-muted); pointer-events: none; }

/* buttons */
.gx-w .gx-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-muted); cursor: pointer; transition: color 0.12s, background-color 0.12s, border-color 0.12s, opacity 0.15s; }
.gx-w .gx-icon-btn:hover { background: rgba(255, 255, 255, 0.06); color: var(--gx-text); }
.gx-w .gx-icon-btn:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-icon-btn:disabled { opacity: 0.3; cursor: default; pointer-events: none; }
.gx-w .gx-btn { display: inline-flex; align-items: center; gap: 6px; flex: none; height: 24px; padding: 0 10px 0 8px; border: 1px solid var(--gx-border-hi); border-radius: 7px; outline: none; background: var(--gx-btn); box-shadow: inset 0 1px 0 var(--gx-bevel); color: var(--gx-text); font-size: 11.5px; font-weight: 520; white-space: nowrap; cursor: pointer; transition: background-color 0.12s, border-color 0.12s, box-shadow 0.12s, opacity 0.12s; }
.gx-w .gx-btn:hover { background: var(--gx-btn-hi); }
.gx-w .gx-btn:active { transform: translateY(1px); }
.gx-w .gx-btn:focus-visible { border-color: var(--gx-accent); box-shadow: 0 0 0 1px var(--gx-accent); }
.gx-w .gx-btn.is-busy { opacity: 0.6; pointer-events: none; }
/* eyedropper button (an icon, or a small labelled button) and the colour chip button; orange while a pick runs */
.gx-w .gx-dropper { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex: none; width: 20px; height: 20px; padding: 0; border: 1px solid transparent; border-radius: 5px; outline: none; background: transparent; color: var(--gx-muted); cursor: pointer; transition: color 0.12s, background-color 0.12s, border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-dropper:hover { background: rgba(255, 255, 255, 0.06); color: var(--gx-text); }
.gx-w .gx-dropper:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-dropper:disabled { opacity: 0.3; cursor: default; pointer-events: none; }
.gx-w .gx-dropper.has-text { width: auto; height: 24px; padding: 0 10px 0 8px; border-color: var(--gx-border-hi); border-radius: 7px; background: var(--gx-btn); box-shadow: inset 0 1px 0 var(--gx-bevel); color: var(--gx-text); font-size: 11.5px; font-weight: 520; white-space: nowrap; }
.gx-w .gx-dropper.has-text:hover { background: var(--gx-btn-hi); }
.gx-w .gx-dropper.has-text:active { transform: translateY(1px); }
.gx-w .gx-dropper.has-text:focus-visible { border-color: var(--gx-accent); box-shadow: 0 0 0 1px var(--gx-accent); }
.gx-w .gx-dropper.is-active, .gx-w .gx-dropper.is-active:hover { border-color: rgba(255, 150, 79, 0.55); background: rgba(255, 150, 79, 0.16); color: var(--gx-accent); }
.gx-w .gx-chipbtn { display: block; flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 5px; outline: none; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); transition: box-shadow 0.12s; }
.gx-w .gx-chipbtn:hover { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.3), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-w .gx-chipbtn:focus-visible, .gx-w .gx-chipbtn[aria-expanded="true"] { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 3.5px var(--gx-accent); }

/* color swatch + popover (Chimera's popover: raised, ringed, a bevel on top) */
.gx-color { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 26px; }
.gx-w .gx-color-tools { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.gx-w .gx-swatch-btn { display: inline-flex; align-items: center; gap: 7px; flex: none; height: 24px; padding: 0 8px 0 3px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); cursor: pointer; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-swatch-btn:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-swatch-btn[aria-expanded="true"] { border-color: var(--gx-accent); }
.gx-w .gx-swatch-btn:focus-visible { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-chip { display: block; width: 18px; height: 16px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-w .gx-hex { color: var(--gx-text); font-family: var(--gx-mono); font-size: 10.5px; letter-spacing: 0.03em; }
.gx-pop { position: fixed; z-index: 2147483000; width: 226px; max-height: calc(100vh - 16px); padding: 10px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--gx-border-hi); border-radius: 10px; background: var(--gx-raised); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), inset 0 1px 0 var(--gx-bevel); opacity: 0; transform: translateY(-4px) scale(0.98); transform-origin: top right; transition: opacity 0.12s ease, transform 0.14s var(--gx-ease); }
.gx-pop.is-above { transform: translateY(4px) scale(0.98); transform-origin: bottom right; }
.gx-pop.is-open { opacity: 1; transform: none; }
.gx-pop .gx-sv { position: relative; height: 132px; overflow: hidden; border-radius: 6px; outline: none; cursor: crosshair; touch-action: none; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
.gx-pop .gx-sv:focus-visible { box-shadow: 0 0 0 2px var(--gx-accent); }
.gx-pop .gx-sv > canvas, .gx-pop .gx-hue > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-pop .gx-hue > canvas { border-radius: 6px; }
.gx-pop .gx-sv-cursor { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%; box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(0, 0, 0, 0.3); pointer-events: none; }
.gx-pop .gx-hue { position: relative; height: 12px; margin-top: 10px; border-radius: 6px; outline: none; cursor: pointer; touch-action: none; }
.gx-pop .gx-hue-cursor { position: absolute; top: -2px; width: 8px; height: 16px; margin-left: -4px; border-radius: 3px; box-shadow: 0 0 0 1.5px #fff, 0 0 0 2.5px rgba(0, 0, 0, 0.5); pointer-events: none; }
.gx-pop .gx-hue:focus-visible .gx-hue-cursor { box-shadow: 0 0 0 1.5px #fff, 0 0 0 3px var(--gx-accent); }
.gx-pop .gx-pop-row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.gx-pop .gx-cmp { display: flex; flex: none; width: 46px; height: 24px; overflow: hidden; border-radius: 6px; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.1); }
.gx-pop .gx-cmp-old { flex: 1 1 0; padding: 0; border: 0; outline: none; cursor: pointer; }
.gx-pop .gx-cmp-old:focus-visible { box-shadow: inset 0 0 0 2px var(--gx-accent); }
.gx-pop .gx-cmp-new { flex: 1 1 0; }
.gx-pop .gx-hexin-wrap { position: relative; flex: 1 1 auto; min-width: 0; }
.gx-pop .gx-hexin-wrap::before { content: "#"; position: absolute; left: 8px; top: 50%; color: var(--gx-muted); font-family: var(--gx-mono); font-size: 11px; line-height: 1; transform: translateY(-50%); pointer-events: none; }
.gx-pop .gx-hexin { width: 100%; height: 24px; padding: 0 8px 0 19px; border: 1px solid var(--gx-border); border-radius: 6px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-family: var(--gx-mono); font-size: 11.5px; letter-spacing: 0.05em; text-transform: uppercase; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-pop .gx-hexin:focus { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-pop .gx-hexin.is-invalid { border-color: var(--gx-danger); }
/* while its eyedropper runs: opaque, the content dimmed (the lit eyedropper stays bright); a press on it only stops the pick */
.gx-pop.is-dropping > :not(.gx-pop-head), .gx-pop.is-dropping .gx-pop-title, .gx-pop.is-dropping .gx-pop-tools > :not(.gx-pop-drop) { filter: saturate(0.4) brightness(0.7); }
.gx-w.gx-pop.is-dropping, .gx-w.gx-pop.is-dropping * { cursor: default; }
.gx-w.gx-pop.is-dropping .gx-pop-drop, .gx-w.gx-pop.is-dropping .gx-pop-drop * { cursor: pointer; }
.gx-pop .gx-pop-head { display: flex; align-items: center; gap: 6px; min-height: 20px; margin: -2px -2px 8px 0; }
.gx-pop .gx-pop-title { flex: 1 1 auto; min-width: 0; overflow: hidden; color: var(--gx-label); font-size: 11.5px; font-weight: 560; white-space: nowrap; text-overflow: ellipsis; }
.gx-pop .gx-pop-tools { display: flex; flex: none; gap: 2px; }
.gx-pop .gx-icon-btn.is-active { border-color: rgba(255, 150, 79, 0.55); background: rgba(255, 150, 79, 0.16); color: var(--gx-accent); }
.gx-pop .gx-hue.is-big { height: 16px; margin-top: 0; border-radius: 8px; }
.gx-pop .gx-hue.is-big > canvas { border-radius: 8px; }
.gx-pop .gx-hue.is-big .gx-hue-cursor { height: 20px; }
.gx-pop .gx-amt { margin-top: 10px; }
.gx-pop .gx-pop-prev { flex: none; width: 24px; height: 24px; border-radius: 6px; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-pop-hfields { display: flex; flex: 1 1 auto; align-items: center; justify-content: space-around; gap: 6px; min-width: 0; }
.gx-pop .gx-default { display: flex; flex: none; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; outline: none; color: #fff; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-default .gx-icon { filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 2px rgba(0, 0, 0, 0.6)); }
.gx-pop .gx-default:focus-visible { box-shadow: 0 0 0 2px var(--gx-raised), 0 0 0 3.5px var(--gx-accent); }
.gx-pop .gx-pop-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px 6px; margin-top: 8px; }
.gx-pop .gx-pop-fields .gx-pf, .gx-pop .gx-pop-hfields .gx-pf { align-items: center; justify-content: space-between; gap: 3px; min-width: 0; }
.gx-pop .gx-num { border-color: var(--gx-border-soft); background: var(--gx-field); }
.gx-pop .gx-pop-label { margin-top: 10px; color: var(--gx-muted); font-size: 11px; }
.gx-pop .gx-swatches { display: grid; grid-template-columns: repeat(8, 18px); gap: 6px; margin-top: 6px; }
.gx-pop .gx-swatch { width: 18px; height: 18px; padding: 0; border: 0; border-radius: 4px; outline: none; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.5); }
.gx-pop .gx-swatch.is-on { box-shadow: 0 0 0 2px var(--gx-raised), 0 0 0 3.5px var(--gx-accent); }
.gx-pop .gx-swatch:focus-visible { outline: 2px solid var(--gx-accent); outline-offset: 2px; }
.gx-pop .gx-swatch:disabled { opacity: 0.3; cursor: default; }

/* color wheel */
.gx-wheel { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; }
.gx-wheel-head { position: relative; display: flex; align-items: center; justify-content: center; width: 100%; min-height: 20px; padding: 0 22px; }
.gx-wheel-head > .gx-label { text-align: center; }
.gx-wheel.gx-modified .gx-wheel-head > .gx-label { color: var(--gx-text); }
.gx-w .gx-wheel-reset { position: absolute; right: 0; top: 50%; margin-top: -10px; }
.gx-w .gx-wheel-reset:disabled { opacity: 0; }
.gx-w .gx-wheel-actions { position: absolute; left: 0; top: 50%; display: flex; gap: 2px; margin-top: -10px; }
.gx-w .gx-wheel-pad { position: relative; flex: none; width: var(--gx-wheel-size, 120px); height: var(--gx-wheel-size, 120px); border-radius: 50%; outline: none; cursor: crosshair; touch-action: none; transition: box-shadow 0.15s; }
.gx-w .gx-wheel-pad > canvas, .gx-w .gx-wheel-pad > svg { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-w .gx-wheel-pad > svg { overflow: visible; pointer-events: none; }
.gx-w .gx-wheel-pad:focus-visible { box-shadow: 0 0 0 2px var(--gx-bg), 0 0 0 4px var(--gx-accent); }
.gx-wheel.is-dragging .gx-wheel-pad { cursor: grabbing; }
.gx-wheel-readout { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 0 8px; font-size: 11px; }
.gx-wheel-readout .gx-num { height: 18px; font-size: 11px; }
.gx-wheel-foot { width: 100%; }
.gx-wheel-foot:empty { display: none; }

/* curve editor */
.gx-curve { display: flex; flex-direction: column; gap: 6px; min-width: 220px; }
.gx-curve-head { display: flex; align-items: center; gap: 6px; }
.gx-curve-head > .gx-seg { flex: 1 1 auto; }
.gx-w .gx-curve-tab .gx-dot { display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; vertical-align: 1px; }
.gx-w .gx-curve-tab.is-modified::after { content: ""; display: inline-block; width: 4px; height: 4px; margin-left: 4px; border-radius: 50%; background: var(--gx-accent); vertical-align: 2px; }
.gx-w .gx-curve-box { position: relative; width: 100%; min-width: 220px; aspect-ratio: 1 / 1; overflow: hidden; border: 1px solid var(--gx-border-soft); border-radius: 8px; outline: none; background: #0c0d0f; cursor: crosshair; touch-action: none; transition: border-color 0.12s; }
@supports not (aspect-ratio: 1 / 1) { .gx-w .gx-curve-box { height: 240px; } }
.gx-w .gx-curve-box > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-w .gx-curve-box:focus-visible { border-color: var(--gx-accent); }
.gx-w .gx-curve-box.is-over-point { cursor: move; }
.gx-w .gx-curve-box.is-removing { cursor: not-allowed; }
.gx-curve-foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-height: 14px; color: var(--gx-muted); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.gx-curve-readout { color: var(--gx-label); white-space: nowrap; }
.gx-curve-hint { overflow: hidden; color: var(--gx-muted); white-space: nowrap; text-overflow: ellipsis; }

/* point field */
.gx-point { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.gx-point > .gx-label { flex: 1 1 auto; }
.gx-point-fields { display: inline-flex; align-items: baseline; gap: 8px; }

/* LUT field */
.gx-lut { display: flex; flex-direction: column; gap: 5px; padding: 2px 0; }
.gx-lut-row { display: flex; align-items: center; gap: 8px; min-width: 0; border-radius: 6px; }
.gx-lut-info { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; line-height: 1.25; }
.gx-lut-name { overflow: hidden; color: var(--gx-text); font-size: 11.5px; white-space: nowrap; text-overflow: ellipsis; }
.gx-lut-meta { color: var(--gx-muted); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.gx-lut.is-empty .gx-lut-name { color: var(--gx-muted); }
.gx-lut.is-dragover .gx-lut-row { outline: 1px dashed var(--gx-accent); outline-offset: 3px; }
.gx-lut-error { color: var(--gx-danger); font-size: 11px; line-height: 1.3; -webkit-user-select: text; user-select: text; }
.gx-lut-error:empty { display: none; }

/* text field */
.gx-text { display: flex; flex-direction: column; gap: 4px; padding: 2px 0; }
.gx-w .gx-textin { width: 100%; height: 24px; padding: 0 8px; border: 1px solid var(--gx-border); border-radius: 7px; outline: none; background: var(--gx-field); box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); color: var(--gx-text); font-size: 11.5px; transition: border-color 0.12s, box-shadow 0.12s; }
.gx-w .gx-textin:hover { border-color: var(--gx-border-hi); }
.gx-w .gx-textin:focus { border-color: var(--gx-focus); box-shadow: 0 0 0 2px var(--gx-accent-dim); }
.gx-w .gx-textin::placeholder { color: var(--gx-faint); }

@media (prefers-reduced-motion: reduce) {
  .gx-w, .gx-w *, .gx-pop { transition: none !important; animation: none !important; }
}
`/*gx-css:end*/;

  // ---------------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------------
  UI.widgets = {
    slider: slider,
    toggle: toggle,
    choice: choice,
    colorSwatch: colorSwatch,
    colorWheel: colorWheel,
    curveEditor: curveEditor,
    pointField: pointField,
    lutField: lutField,
    textField: textField,
    // extras
    numberField: numberField,
    gradients: GRADIENTS,
    hueGradient: hueGradient,
    closePopovers: closePopovers,
    popoverOpen: function () { return !!openPopover; },
    ensureStyles: ensureStyles,
    css: CSS
  };

  // Colour picking: the colour popover, eyedropper buttons, colour chips, recent colours.
  UI.widgets.colorPopover = colorPopover;
  UI.widgets.dropper = dropper;
  UI.widgets.colorChip = colorChip;
  /** The colour a hue chip shows for hue° at amount (0..1, or null): hsv(hue, max(0.15, amount) | 0.8, 0.95). */
  UI.widgets.hueChipColor = hueChipHex;
  /**
   * Recent colours (newest first, at most MAX), kept in UI.host.storage under KEY (or `key`) and
   * read on first use: load(key?) -> Promise<list>, list(key?) -> list, push(hex, key?) -> list.
   */
  UI.widgets.recentColors = {
    KEY: RECENT_KEY,
    MAX: RECENT_MAX,
    load: function (key) { return recentLoad(key || RECENT_KEY); },
    list: function (key) { return recentEntry(key || RECENT_KEY).list.slice(); },
    push: function (hex, key) { return recentPush(key || RECENT_KEY, hex); }
  };

  // No DOM work at load time: ensureStyles() runs on the first factory call (or call it yourself).
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/55-luts.js ---- */
/*
 * ChimeraFX Studio — the built-in LUTs in the Studio (UI.luts).
 *
 * The LUT browser: a popover over the LUT field ("Browse…" in UI.widgets.lutField) with
 * category pills, search and a grid of tiles, one per built-in (ChimeraFX.lutLibrary), each
 * previewed ON THE CURRENT IMAGE. Thumbnails are a one-tool look (the lut tool in Subject
 * for camera log conversions, in Post for creative LUTs) rendered lazily in idle time on the
 * renderer's thumbnail proxy (like My Looks), cached per image + id@v; the LUT field and the
 * tool library's LUTs group paint the same thumbnails. A typed search looks through every
 * category (the pills show no selection until it is cleared) and lists name matches first.
 *
 * Clicking a tile applies it to the tool as a non-final edit ({ lut: ref, name: '' }: the
 * chip then shows the built-in's name; a name the user typed stays), so however many LUTs
 * are tried in one session it is ONE undo step, made final when the browser closes. Esc, a
 * click outside or the close button closes it and keeps the last pick. Arrow keys move
 * between tiles, Enter or Space applies. A camera log conversion shows a hint with "Move to
 * start of Subject" while its tool is not the first tool in Subject.
 *
 * Look files: portableLook() gives every built-in reference a baked 33³ copy for exported
 * .cfxlook files (they render in builds without that built-in); compactLook() strips such
 * copies again on import, so XMP, My Looks, the session and the undo history keep ~50-byte
 * references.
 *
 * No DOM work at load time: everything is built when the browser opens.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var LU = UI.luts = {};
  var ALL = 'All';
  var POP_W = 340, POP_H = 460;
  var hasOwn = Object.prototype.hasOwnProperty;

  function lib() { return LS && LS.lutLibrary ? LS.lutLibrary : null; }
  function connected(node) {
    if (!node) return false;
    if (typeof node.isConnected === 'boolean') return node.isConnected;
    return !!(document.body && document.body.contains(node));
  }

  // ---------------------------------------------------------------------------
  // Entries
  // ---------------------------------------------------------------------------
  /** True if `entry` matches every word of the search `q` (name, category, description). */
  LU.matches = function (entry, q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return true;
    var hay = (entry.name + ' ' + entry.category + ' ' + entry.description + (entry.kind === 'camera' ? ' camera log' : '')).toLowerCase();
    return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
  };

  function words(s) { return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); }
  /**
   * How well `entry` answers the search `q`: 2 = a name match (it matches, and every word of the
   * query starts a word of the name: 'golden' → Golden Hour, 's-log3' → S-Log3 / …), 1 = a match
   * in the category or description only, 0 = no match. An empty query is 1 for everything.
   */
  LU.rank = function (entry, q) {
    if (!String(q || '').trim()) return 1;
    if (!LU.matches(entry, q)) return 0;
    var name = words(entry.name), qw = words(q);
    var inName = qw.length > 0 && qw.every(function (w) {
      return name.some(function (n) { return n.indexOf(w) === 0; });
    });
    return inName ? 2 : 1;
  };

  /**
   * Built-ins (latest versions, in category order), filtered: { category, query }. With a query,
   * name matches come first (LU.rank), then the rest; each keeps the library order.
   */
  LU.list = function (o) {
    o = o || {};
    var L = lib();
    if (!L) return [];
    var all = L.list(o.category && o.category !== ALL ? { category: o.category } : null);
    if (!String(o.query || '').trim()) return all;
    return all.map(function (e, i) { return { e: e, i: i, r: LU.rank(e, o.query) }; })
      .filter(function (x) { return x.r > 0; })
      .sort(function (a, b) { return b.r - a.r || a.i - b.i; })
      .map(function (x) { return x.e; });
  };

  /** 'All', then the categories that hold built-ins. */
  LU.categories = function () {
    var L = lib();
    return [ALL].concat(L ? L.categories() : []);
  };

  /** The built-in a `lut` value renders with (a reference, an id or an entry), or null. */
  LU.entryOf = function (value) {
    var L = lib();
    if (!L || !value) return null;
    if (typeof value === 'object' && !L.isRef(value) && typeof value.id === 'string') value = L.ref(value);
    var d = L.describe(typeof value === 'string' ? L.ref(value) : value);
    return d.entry || null;
  };

  /** Where a built-in's thumbnail (and a library add) puts the lut tool. */
  LU.stageFor = function (entry) { return entry && entry.kind === 'camera' ? 'subject' : 'post'; };

  // ---------------------------------------------------------------------------
  // Thumbnails
  // ---------------------------------------------------------------------------
  var looks = Object.create(null);    // id@v -> one-tool look
  var cache = Object.create(null);    // imageId|id@v -> { width, height, data } | { error }
  var cacheKeys = [];
  var CACHE_MAX = 64;
  var slots = [];                     // { canvas, key, entry }: canvases showing (or waiting for) a thumbnail
  var queue = [], queued = Object.create(null);
  var pumpId = null, waitTimer = null, pruneTimer = null, warned = false;

  /** The look a built-in's thumbnail renders: one lut tool (Subject for camera entries, else Post). */
  LU.thumbLook = function (entry) {
    var k = entry.id + '@' + entry.v;
    if (!looks[k]) {
      var look = LS.look.create(entry.name);
      LS.look.addTool(look, 'lut', LU.stageFor(entry), { lut: lib().ref(entry.id, entry.v) });
      looks[k] = look;
    }
    return looks[k];
  };

  /** Cache key of a built-in's thumbnail on an image (default: the current one), or null without an image. */
  LU.thumbKey = function (entry, imageId) {
    var img = imageId === undefined ? (UI.renderer && UI.renderer.imageId) : imageId;
    return img && entry ? img + '|' + entry.id + '@' + entry.v : null;
  };

  /** The cached thumbnail of a built-in on the current image ({ width, height, data }), or null. */
  LU.thumb = function (entry) {
    var k = LU.thumbKey(entry);
    return k && hasOwn.call(cache, k) ? cache[k] : null;
  };

  function cacheSet(k, v) {
    if (!hasOwn.call(cache, k)) cacheKeys.push(k);
    cache[k] = v;
    while (cacheKeys.length > CACHE_MAX) delete cache[cacheKeys.shift()];
  }

  /** Renders (or returns the cached) thumbnail of a built-in on the current image. Null without an image. */
  LU.renderThumb = function (entry) {
    var R = UI.renderer, k = LU.thumbKey(entry);
    if (!k || !R || !R.thumb) return null;
    if (hasOwn.call(cache, k)) return cache[k];
    var res;
    try {
      res = R.renderThumb(LU.thumbLook(entry));
    } catch (err) {
      if (!warned && window.console) console.warn('[ChimeraFX] LUT thumbnail for "' + entry.name + '" failed:', err);
      warned = true;
      res = { error: err };
    }
    if (res) cacheSet(k, res);
    return res;
  };

  function paintPixels(canvas, res) {
    var R = UI.renderer;
    if (canvas.width !== res.width || canvas.height !== res.height) { canvas.width = res.width; canvas.height = res.height; }
    var id = R.makeImageData(res.width, res.height);
    id.data.set(res.data);
    var ctx = canvas.getContext('2d');
    if (ctx) ctx.putImageData(id, 0, 0);
  }
  function paintSlot(slot, res) {
    var box = slot.canvas.parentNode;
    if (res && !res.error && res.data) paintPixels(slot.canvas, res);
    if (box && box.classList) { box.classList.remove('is-pending'); box.classList.toggle('is-error', !!(res && res.error)); }
  }
  function paintPending(slot) {
    var R = UI.renderer, o = R && R.thumbOriginal ? R.thumbOriginal() : null;
    if (o) paintPixels(slot.canvas, o);
    var box = slot.canvas.parentNode;
    if (box && box.classList) { box.classList.add('is-pending'); box.classList.remove('is-error'); }
  }

  function wanted(key) {
    for (var i = 0; i < slots.length; i++) if (slots[i].key === key && connected(slots[i].canvas)) return true;
    return false;
  }
  function prune() { slots = slots.filter(function (s) { return connected(s.canvas); }); }
  /**
   * Forgets canvases that left the page, once the current task is over: callers build a tile,
   * paint it, then attach it, so a canvas that is not in the page yet must survive until
   * then. Runs for cached thumbnails too (the library and the browser rebuild their rows on
   * every search), so old canvases and their pixels don't pile up.
   */
  function prunePending() {
    if (pruneTimer !== null) return;
    pruneTimer = setTimeout(function () { pruneTimer = null; prune(); }, 0);
  }

  function schedule() {
    if (pumpId !== null || waitTimer !== null || !queue.length) return;
    pumpId = D.idle(pump, 300);
  }

  function pump(deadline) {
    pumpId = null;
    var R = UI.renderer;
    if (!R || !R.thumb) return;
    // Not while the user drags a control or the preview is rendering.
    if (R.isBusy()) {
      waitTimer = setTimeout(function () { waitTimer = null; schedule(); }, 220);
      return;
    }
    var start = D.now();
    while (queue.length) {
      var key = queue.shift(), entry = queued[key];
      delete queued[key];
      if (!entry || key !== LU.thumbKey(entry) || !wanted(key)) continue;
      var res = LU.renderThumb(entry);
      slots.forEach(function (s) { if (s.key === key) paintSlot(s, res); });
      var left = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 0;
      if (D.now() - start > 14 || (deadline && !deadline.didTimeout && left < 4)) break;
    }
    prune();
    if (queue.length) schedule();
  }

  /**
   * Shows built-in `entry` on the current image in `canvas` (whose parent gets 'is-pending'
   * until it is ready): from the cache, or the original image now and the thumbnail once
   * it has rendered in idle time. A canvas shows one entry; calling again switches it.
   */
  LU.thumbInto = function (canvas, entry) {
    if (!canvas || !entry || !lib()) return;
    var slot = null;
    for (var i = 0; i < slots.length; i++) if (slots[i].canvas === canvas) { slot = slots[i]; break; }
    if (!slot) {
      slot = { canvas: canvas };
      slots.push(slot);
      if (slots.length > 48) prunePending();
    }
    var key = LU.thumbKey(entry);
    slot.key = key;
    slot.entry = entry;
    var res = key && hasOwn.call(cache, key) ? cache[key] : null;
    if (res) { paintSlot(slot, res); return; }
    paintPending(slot);
    if (key && !queued[key]) { queued[key] = entry; queue.push(key); }
    schedule();
  };

  /** How many canvases the thumbnails keep track of (diagnostics and tests). */
  LU.trackedCanvases = function () { return slots.length; };

  // A new image: thumbnails of the old one are useless; repaint whatever is on screen.
  S.on('image', function () {
    cache = Object.create(null);
    cacheKeys = [];
    queue = [];
    queued = Object.create(null);
    prune();
    slots.slice().forEach(function (s) { LU.thumbInto(s.canvas, s.entry); });
  });

  // ---------------------------------------------------------------------------
  // Applying built-ins to a tool
  // ---------------------------------------------------------------------------
  function refOf(v) {
    var L = lib();
    if (v === null || v === undefined || v === '') return null;
    if (L.isRef(v)) return L.compact(v);
    return L.ref(v); // an id or an entry
  }

  /**
   * True if the `name` of tool `tool` only echoes its LUT (empty, or the current LUT's title as
   * filled in when a .cube was loaded), so a new LUT should clear it; false for a name the
   * user typed (or a tool without a name).
   */
  function autoName(tool) {
    var def = S.def(tool), spec = def ? S.findSpec(def, 'name') : null;
    if (!spec || spec.type !== 'text') return false;
    var name = tool.params.name, cur = tool.params.lut;
    return !name || (!!cur && typeof cur.title === 'string' && name === cur.title);
  }

  /**
   * A browsing session on tool `toolId`. pick(idOrRefOrNull) sets the tool's `lut` as a
   * non-final edit (and clears its `name` unless the user typed one, so the chip shows the
   * built-in's name): every pick of one session merges into ONE undo step of its own (never
   * into an edit just before it, such as a Clear or the previous session). finish() makes it
   * final — unless something else changed the look since the last pick (another edit,
   * undo/redo), which already closed that undo step. Returns null for an unknown tool.
   */
  LU.pickSession = function (toolId) {
    var start = S.getTool(toolId);
    if (!start) return null;
    var picked = false, merging = false, own = false, last = null, done = false;
    var clearName = autoName(start); // decided once: every pick of a session sets the same keys (one undo step)
    var off = S.on('look', function () { if (!own) merging = false; });
    function apply(ref, final) {
      var values = { lut: ref };
      if (clearName) values.name = '';
      own = true;
      try { S.setParams(toolId, values, { final: final, source: 'luts', newStep: !merging }); } finally { own = false; }
    }
    return {
      /** Applies a built-in (id, entry or reference) or null. False if the tool is gone or the id unknown. */
      pick: function (v) {
        var tool = S.getTool(toolId);
        if (done || !tool) return false;
        var ref = refOf(v);
        if (v !== null && v !== undefined && !ref) return false;
        last = ref;
        if (LS.util.stableStringify(tool.params.lut) === LS.util.stableStringify(ref) && !(clearName && tool.params.name)) return true;
        apply(ref, false);
        picked = true;
        merging = true;
        return true;
      },
      finish: function () {
        if (done) return;
        done = true;
        off();
        if (picked && merging && S.getTool(toolId)) apply(last, true);
      },
      picked: function () { return picked; },
      value: function () { return last; }
    };
  };

  /** True if tool `toolId` holds a camera log conversion but is not the first tool in Subject. */
  LU.needsMove = function (toolId) {
    var tool = S.getTool(toolId);
    if (!tool) return false;
    var entry = LU.entryOf(tool.params && tool.params.lut);
    if (!entry || entry.kind !== 'camera') return false;
    return !(tool.stage === 'subject' && S.indexInStage(tool) === 0);
  };

  /** Moves tool `toolId` to the start of Subject (one undo step). False if it can't move. */
  LU.moveToStart = function (toolId) { return S.moveTool(toolId, 'subject', 0); };

  /**
   * The camera-log hint for tool `toolId`: "…first in Subject" with a Move button, shown
   * only while LU.needsMove(toolId). Follows the look by itself. o.onMoved() runs after a
   * move (the button hides, so the caller puts the focus somewhere useful).
   * -> { el, update(), destroy() }
   */
  LU.cameraHint = function (o) {
    o = o || {};
    var toolId = o.toolId;
    var btn = h('button', { type: 'button', class: 'btn btn-sm lut-hint-btn' }, 'Move to start of Subject');
    var el = h('div', { class: 'lut-hint', hidden: true },
      h('div', { class: 'lut-hint-text' }, D.icon('info', 14),
        h('span', null, 'Camera log conversions work best as the first tool in Subject.')),
      btn);
    function update() { el.hidden = !LU.needsMove(toolId); }
    btn.addEventListener('click', function () {
      var moved = LU.moveToStart(toolId);
      update();
      if (moved && typeof o.onMoved === 'function') o.onMoved();
    });
    var off = S.on('look', function (e) {
      if (e && (e.kind === 'structure' || e.kind === 'replace' || (e.kind === 'params' && e.toolId === toolId))) update();
    });
    update();
    return { el: el, update: update, destroy: function () { off(); D.remove(el); } };
  };

  // ---------------------------------------------------------------------------
  // The browser popover
  // ---------------------------------------------------------------------------
  var current = null;        // the open browser
  var lastCategory = ALL;    // remembered while the Studio is open

  LU.isOpen = function () { return !!current; };
  LU.close = function () { if (current) current.close(false); };

  /**
   * Opens the LUT browser next to `anchor`.
   *   o.value     the `lut` value to highlight (read from the tool when o.toolId is given)
   *   o.toolId    the lut tool to edit: picks go to UI.state (one undo step per session)
   *   o.onPick(refOrNull, { final, applied })  after every pick (final: false) and once on close
   *               when something was picked (final: true; with a tool, the value it holds then,
   *               which an undo while browsing may have changed); applied: the tool was edited already
   *   o.onClose({ picked, value })
   * A second open() for the same anchor closes it (the anchor toggles). Returns the
   * browser { el, close(returnFocus) } or null.
   */
  LU.open = function (o) {
    o = o || {};
    var L = lib();
    if (!L || !D.overlayRoot) return null;
    if (current) {
      var same = !!o.anchor && current.anchor === o.anchor;
      current.close(false);
      if (same) return null;
    }
    D.closeMenus();
    if (UI.widgets && typeof UI.widgets.closePopovers === 'function') { try { UI.widgets.closePopovers(); } catch (e) { /* ignore */ } }

    var anchor = o.anchor || null;
    var toolId = o.toolId && S.getTool(o.toolId) ? o.toolId : null;
    var session = toolId ? LU.pickSession(toolId) : null;
    var value = toolId ? S.getTool(toolId).params.lut : (o.value || null);
    var category = LU.categories().indexOf(lastCategory) >= 0 ? lastCategory : ALL;
    // The current LUT stays in view: a remembered category that doesn't hold it opens as All.
    var openEntry = LU.entryOf(value);
    if (openEntry && category !== ALL && openEntry.category !== category) category = ALL;
    var query = '';
    var picked = false, lastPick = null, closed = false;
    var tiles = [];            // { el, entry, canvas, seen }
    var curId = null;
    var observer = null, offs = [];

    // --- markup -----------------------------------------------------------------
    // Photoshop's dialog may take Esc itself and close the whole Studio without applying (not
    // yet checked in 0.2: README, Limits), so the copy there doesn't send people to Esc.
    var escCopy = !(UI.host && UI.host.kind === 'photoshop');
    var searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search LUTs', 'aria-label': 'Search LUTs', spellcheck: 'false', autocomplete: 'off' });
    var clearBtn = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    var closeBtn = h('button', { type: 'button', class: 'icon-btn icon-btn-sm', title: escCopy ? 'Close (Esc)' : 'Close', 'aria-label': 'Close the LUT browser' }, D.icon('close', 14));
    var head = h('div', { class: 'lut-pop-head' },
      h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clearBtn), closeBtn);
    var pills = h('div', { class: 'lut-pills', role: 'radiogroup', 'aria-label': 'Category' });
    var body = h('div', { class: 'lut-scroll', role: 'listbox', 'aria-label': 'Built-in LUTs' });
    var detail = h('div', { class: 'lut-detail', 'aria-live': 'polite' });
    var hint = toolId ? LU.cameraHint({ toolId: toolId, onMoved: function () { focusCurrent(); } }) : null;
    var pop = h('div', { class: 'lut-pop', role: 'dialog', 'aria-label': 'Built-in LUTs', tabindex: '-1' }, head, pills, body, detail);

    LU.categories().forEach(function (c) {
      var b = h('button', { type: 'button', class: 'lut-pill', role: 'radio', 'data-cat': c }, c);
      b.addEventListener('click', function () { setCategory(c); });
      pills.appendChild(b);
    });

    // --- state ------------------------------------------------------------------
    function idOf(v) { var e = LU.entryOf(v); return e ? e.id : null; }
    /** A typed query searches every category; `category` keeps the pill to go back to. */
    function searching() { return !!query.trim(); }

    function paintPills() {
      var s = searching();
      D.$$('.lut-pill', pills).forEach(function (b) {
        var mine = b.getAttribute('data-cat') === category, on = mine && !s;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = mine ? 0 : -1;
      });
    }

    /** Shows category `c`; a pill picked while searching clears the search. */
    function setCategory(c) {
      var s = searching();
      if (c === category && !s) return;
      category = c;
      lastCategory = c;
      if (s) {
        update.cancel();
        searchEl.value = '';
        query = '';
        head.classList.remove('has-query');
      }
      paintPills();
      render();
      body.scrollTop = 0;
    }

    function syncDetail() {
      D.empty(detail);
      var d = L.describe(value);
      if (d.entry) {
        detail.appendChild(h('div', { class: 'lut-detail-title' },
          h('span', { class: 'lut-detail-name', title: d.entry.name }, d.entry.name + (d.state === 'newer' ? ' (needs update)' : '')),
          h('span', { class: 'lut-tag' }, d.entry.category)));
        detail.appendChild(h('p', { class: 'lut-detail-text' }, d.entry.description));
      } else if (d.state === 'custom') {
        detail.appendChild(h('p', { class: 'lut-detail-text' }, 'Now using a loaded .cube' + (d.title ? ' (' + d.title + ')' : '') + '. Click a LUT to use it instead.'));
      } else {
        detail.appendChild(h('p', { class: 'lut-detail-text' }, 'Click a LUT to apply it. Trying several still makes one undo step.' + (escCopy ? ' Esc closes.' : '')));
      }
      if (hint) { detail.appendChild(hint.el); hint.update(); }
    }

    function roving() {
      var on = null;
      tiles.forEach(function (t) { if (!on && t.entry.id === curId) on = t; });
      on = on || tiles[0];
      tiles.forEach(function (t) { t.el.tabIndex = t === on ? 0 : -1; });
    }

    function syncCurrent(v) {
      value = v || null;
      curId = idOf(value);
      tiles.forEach(function (t) {
        var on = t.entry.id === curId;
        t.el.classList.toggle('is-on', on);
        t.el.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      var ae = document.activeElement;
      if (!(ae && pop.contains(ae) && ae.classList && ae.classList.contains('lut-tile'))) roving();
      syncDetail();
      position(true); // the footer may have grown (the camera hint)
    }

    function pick(entry) {
      var ref = L.ref(entry.id, entry.v);
      picked = true;
      lastPick = ref;
      // With a tool, the state's 'look' event brings the new value back (see below).
      if (session) session.pick(ref);
      else syncCurrent(ref);
      if (o.onPick) o.onPick(ref, { final: false, applied: !!session });
    }

    // --- tiles ------------------------------------------------------------------
    function tile(entry) {
      var canvas = h('canvas', { width: 16, height: 9 });
      var camera = entry.kind === 'camera';
      var el = h('button', {
        type: 'button', class: ['lut-tile', camera && 'is-wide', entry.id === curId && 'is-on'],
        role: 'option', 'aria-selected': entry.id === curId ? 'true' : 'false', tabindex: '-1',
        'data-id': entry.id, title: entry.name + '\n' + entry.description
      },
      h('span', { class: 'lut-preview' }, canvas),
      h('span', { class: 'lut-text' },
        h('span', { class: 'lut-name' }, entry.name),
        camera ? h('span', { class: 'lut-tag' }, 'Camera') : null));
      var t = { el: el, entry: entry, canvas: canvas, seen: false };
      el.addEventListener('click', function () { pick(entry); });
      el.addEventListener('focus', function () { tiles.forEach(function (x) { x.el.tabIndex = x === t ? 0 : -1; }); });
      tiles.push(t);
      return el;
    }

    function showThumb(t) {
      if (t.seen) return;
      t.seen = true;
      LU.thumbInto(t.canvas, t.entry);
    }

    function render() {
      if (observer) observer.disconnect();
      tiles = [];
      D.empty(body);
      var q = query.trim();
      // A search looks through every category; the results come ranked (names first), in one grid.
      var list = LU.list({ category: q ? ALL : category, query: q });
      if (!list.length) {
        body.appendChild(h('div', { class: 'panel-empty lut-empty' }, q ? 'No LUTs match “' + q + '”.' : 'No LUTs here.'));
      } else if (q) {
        body.appendChild(h('div', { class: 'lut-cat' },
          h('div', { class: 'lut-grid', role: 'group', 'aria-label': 'Search results' }, list.map(tile))));
      } else {
        var groups = [];
        list.forEach(function (e) {
          var g = groups[groups.length - 1];
          if (!g || g.category !== e.category) groups.push(g = { category: e.category, entries: [] });
          g.entries.push(e);
        });
        groups.forEach(function (g) {
          body.appendChild(h('div', { class: 'lut-cat' },
            category === ALL ? h('div', { class: 'lut-cat-head' }, g.category) : null,
            h('div', { class: 'lut-grid', role: 'group', 'aria-label': g.category }, g.entries.map(tile))));
        });
      }
      roving();
      if (window.IntersectionObserver) {
        observer = observer || new IntersectionObserver(function (list2) {
          list2.forEach(function (en) {
            if (!en.isIntersecting) return;
            for (var i = 0; i < tiles.length; i++) if (tiles[i].el === en.target) { showThumb(tiles[i]); break; }
          });
        }, { root: body, rootMargin: '120px 0px' });
        tiles.forEach(function (t) { observer.observe(t.el); });
      } else {
        tiles.forEach(showThumb);
      }
      position(true);
    }

    function focusTile(el) {
      if (!el) return;
      tiles.forEach(function (t) { t.el.tabIndex = t.el === el ? 0 : -1; });
      el.focus();
    }
    /** The current LUT's tile (else the first), or the search when nothing is listed. */
    function focusCurrent() {
      var on = null;
      tiles.forEach(function (t) { if (!on && t.entry.id === curId) on = t; });
      if (on || tiles.length) focusTile((on || tiles[0]).el);
      else searchEl.focus();
    }

    /** Arrow keys: left/right in reading order, up/down to the nearest tile in the next row. */
    function neighbour(from, key) {
      var list = tiles.map(function (t) { return t.el; }), i = list.indexOf(from);
      if (key === 'ArrowLeft') return list[i - 1] || null;
      if (key === 'ArrowRight') return list[i + 1] || null;
      if (key === 'Home') return list[0];
      if (key === 'End') return list[list.length - 1];
      var r = from.getBoundingClientRect(), cx = r.left + r.width / 2, down = key === 'ArrowDown';
      var row = null, best = null, bestDx = Infinity;
      list.forEach(function (t) {
        var q = t.getBoundingClientRect();
        if (down ? q.top < r.bottom - 1 : q.bottom > r.top + 1) return;
        if (row === null || (down ? q.top < row - 1 : q.top > row + 1)) { row = q.top; best = null; bestDx = Infinity; }
        if (Math.abs(q.top - row) > 1) return;
        var dx = Math.abs(q.left + q.width / 2 - cx);
        if (dx < bestDx) { bestDx = dx; best = t; }
      });
      return best;
    }

    body.addEventListener('keydown', function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('lut-tile')) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
      e.preventDefault();
      var to = neighbour(t, e.key);
      if (to) focusTile(to);
      else if (e.key === 'ArrowUp') searchEl.focus();
    });

    // --- search -----------------------------------------------------------------
    // While a query is typed the pills show no selection; clearing it goes back to the pill.
    var update = D.debounce(function () {
      var was = query.trim();
      query = searchEl.value;
      head.classList.toggle('has-query', !!query);
      paintPills();
      render();
      if (query.trim() !== was) body.scrollTop = 0;
    }, 80);
    searchEl.addEventListener('input', update);
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        update.flush();
        if (tiles.length) focusCurrent();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        update.flush();
        if (tiles.length) pick(tiles[0].entry);
      } else if (e.key === 'Escape' && searchEl.value) {
        e.preventDefault();
        e.stopPropagation();
        clearBtn.click();
      }
    });
    clearBtn.addEventListener('click', function () {
      update.cancel();
      searchEl.value = '';
      query = '';
      head.classList.remove('has-query');
      paintPills();
      render();
      searchEl.focus();
    });

    pills.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var btns = D.$$('.lut-pill', pills), i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      var j = (i + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length;
      setCategory(btns[j].getAttribute('data-cat'));
      btns[j].focus();
    });

    closeBtn.addEventListener('click', function () { close(true); });

    // Keys pressed in the browser stay in it (Delete, E, F, 1… are app shortcuts); ⌘/Ctrl
    // shortcuts (undo, redo) still reach the app.
    pop.addEventListener('keydown', function (e) {
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });

    // --- placement --------------------------------------------------------------
    /**
     * Below the anchor if it fits, else above it; when neither side has room (short windows)
     * it keeps its full height and moves up over the anchor. Clamped to the window.
     * keep: the list changed (search, category): the edge next to the anchor stays put, so
     * the browser doesn't jump while typing.
     */
    var place = null;
    function position(keep) {
      if (closed) return;
      if (anchor && !connected(anchor)) { close(false); return; }
      var vw = window.innerWidth, vh = window.innerHeight, m = 8, gap = 6;
      var r = anchor ? anchor.getBoundingClientRect() : { left: (vw - POP_W) / 2, right: (vw + POP_W) / 2, top: vh / 2, bottom: vh / 2 };
      var pw = Math.min(POP_W, vw - 2 * m);
      var natural = Math.min(POP_H, vh - 2 * m);
      pop.style.width = pw + 'px';
      pop.style.maxHeight = natural + 'px';
      var ph = pop.offsetHeight, top;
      if (keep === true && place) top = place.over ? place.bottom - ph : place.top;
      else {
        var below = vh - m - (r.bottom + gap), above = r.top - gap - m;
        place = { over: below < natural && above >= natural };
        top = place.over ? r.top - gap - ph : r.bottom + gap;
      }
      top = D.clamp(top, m, Math.max(m, vh - m - ph));
      place.top = top;
      place.bottom = top + ph;
      var left = D.clamp(r.left, m, Math.max(m, vw - m - pw));
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
    }

    // --- dismissal and state ----------------------------------------------------
    function close(returnFocus) {
      if (closed) return;
      closed = true;
      update.cancel();
      if (observer) observer.disconnect();
      offs.forEach(function (f) { f(); });
      if (hint) hint.destroy();
      if (session) session.finish();
      D.remove(pop);
      if (anchor && anchor.setAttribute) { anchor.setAttribute('aria-expanded', 'false'); anchor.classList.remove('is-open'); }
      if (current === api) current = null;
      // With a tool, report what it holds now: an undo while browsing may have taken the last pick back.
      var tool = session ? S.getTool(toolId) : null;
      if (picked && o.onPick) o.onPick(tool ? (tool.params.lut || null) : lastPick, { final: true, applied: !!session });
      if (returnFocus && anchor && connected(anchor)) { try { anchor.focus(); } catch (e) { /* ignore */ } }
      if (o.onClose) o.onClose({ picked: picked, value: lastPick });
    }

    offs.push(D.on(document, 'pointerdown', function (e) {
      if (!pop.contains(e.target) && !(anchor && anchor.contains(e.target))) close(false);
    }, true));
    // Esc closes it wherever the focus is (also when a hidden button took the focus away),
    // except while it clears the search or belongs to a menu or dialog.
    offs.push(D.on(document, 'keydown', function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      var t = e.target;
      if (t === searchEl && searchEl.value) return;
      if (t && t.closest && t.closest('.menu, .modal')) return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }, true));
    offs.push(D.on(pop, 'focusout', function (e) {
      var t = e.relatedTarget;
      if (t && !pop.contains(t) && !(anchor && anchor.contains(t))) close(false);
    }));
    offs.push(D.on(window, 'resize', position));
    offs.push(D.on(document, 'scroll', function (e) { if (!pop.contains(e.target)) position(); }, true));
    if (toolId) {
      offs.push(S.on('look', function () {
        var tool = S.getTool(toolId);
        if (!tool) { close(false); return; }
        if (tool.params.lut !== value) syncCurrent(tool.params.lut);
      }));
      offs.push(S.on('select', function () { if (S.selectedId !== toolId) close(false); }));
    }

    var api = { el: pop, anchor: anchor, close: close };
    current = api;
    curId = idOf(value);
    paintPills();
    D.overlayRoot().appendChild(pop);
    if (anchor && anchor.setAttribute) { anchor.setAttribute('aria-expanded', 'true'); anchor.classList.add('is-open'); }
    render();
    syncDetail();
    position();
    // The current LUT in view, the search focused (type to filter, ↓ to the tiles).
    for (var i = 0; i < tiles.length; i++) {
      if (tiles[i].entry.id === curId) {
        var el = tiles[i].el;
        body.scrollTop = Math.max(0, el.offsetTop - (body.clientHeight - el.offsetHeight) / 2);
        break;
      }
    }
    try { searchEl.focus({ preventScroll: true }); } catch (e) { searchEl.focus(); }
    return api;
  };

  // ---------------------------------------------------------------------------
  // Look files
  // ---------------------------------------------------------------------------
  var lutKeyCache = Object.create(null);
  function lutKeys(type) {
    if (!hasOwn.call(lutKeyCache, type)) {
      var def = typeof type === 'string' ? LS.getTool(type) : null;
      lutKeyCache[type] = def ? def.params.filter(function (p) { return p.type === 'lut'; }).map(function (p) { return p.key; }) : [];
    }
    return lutKeyCache[type];
  }

  /**
   * A copy of `look` (v2, a v1 { tools } chain or raw imported JSON) with fn(value) applied
   * to every `lut`-type param of every tool: each pass, the Top group and v1 tools.
   */
  LU.mapLuts = function (look, fn) {
    if (!look || typeof look !== 'object') return look;
    var out = S.clone(look);
    function each(list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (t) {
        if (!t || typeof t !== 'object' || !t.params || typeof t.params !== 'object') return;
        lutKeys(t.type).forEach(function (k) { if (hasOwn.call(t.params, k)) t.params[k] = fn(t.params[k]); });
      });
    }
    each(out.tools);
    if (Array.isArray(out.passes)) out.passes.forEach(function (p) { if (p && typeof p === 'object') each(p.tools); });
    if (out.top) each(Array.isArray(out.top) ? out.top : out.top.tools);
    return out;
  };

  /** For exported look files: every built-in reference carries a baked copy (LS.lutLibrary.portable). */
  LU.portableLook = function (look, size) {
    var L = lib();
    return L ? LU.mapLuts(look, function (v) { return L.portable(v, size || L.DEFAULT_CUBE_SIZE); }) : look;
  };

  /** For imported looks: built-ins this build has go back to bare references (LS.lutLibrary.compact). */
  LU.compactLook = function (look) {
    var L = lib();
    return L ? LU.mapLuts(look, function (v) { return L.compact(v); }) : look;
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/60-controls.js ---- */
/*
 * ChimeraFX Studio — controls panel (UI.controls).
 *
 * Shows the selected tool: a header (icon, name, stage, description, enable,
 * reset, duplicate, delete) and one widget per param spec, built with the
 * UI.widgets factories (docs/UI.md):
 *   number -> slider (rainbow track for hue params) · bool -> toggle · choice -> choice
 *   color -> colorSwatch · wheel -> colorWheel (+ its '<key>Level' number as a slim slider below)
 *   curve -> curveEditor (histogram backdrop from the preview) · point -> pointField (+ viewer handle)
 *   lut -> lutField · text -> textField
 * `showIf` hides params, `advanced` params go into a collapsed "More" section.
 * Edits go through UI.state.setParam (live render; one undo step per gesture).
 *
 * Colour picking (docs/UI.md): what LS.pick.targetsOf(def) offers becomes accessories —
 *   color      -> the swatch's eyedropper (beside it and in its popover)
 *   hue        -> a chip that opens the hue popover + an eyedropper beside the hue slider
 *   hueOffset  -> the same beside the offset slider (the chip shows the shifted hue)
 *   wheel + neutralize (a wheel) -> an eyedropper menu in the wheel's head
 *   neutralize (tool level)      -> a "White balance" row above the params
 * Every pick goes through LS.pick.resolvePick and lands as one S.setParams; the I key
 * (UI.state 'pickRequest') starts the selected tool's primary target.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var C = UI.controls = {};
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  var MOD = IS_MAC ? '⌘' : 'Ctrl+';

  var root = null;
  var cur = null;       // { toolId, type, widgets, rows, specs, curves, head }
  var moreOpen = false;
  var histTimer = null;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  function isHue(spec) {
    return (spec.unit === '°' && spec.max === 360) || /hue/i.test(spec.key);
  }

  function hueGradient(spec) {
    var min = typeof spec.min === 'number' ? spec.min : 0;
    var max = typeof spec.max === 'number' ? spec.max : 360;
    var n = Math.max(2, Math.min(24, Math.ceil(Math.abs(max - min) / 15)));
    var stops = [];
    for (var i = 0; i <= n; i++) {
      var v = min + (max - min) * i / n;
      var c = LS.color.hsvToRgb(LS.util.wrapDeg(v), 0.72, 0.92);
      stops.push(LS.color.rgbToHex(c[0], c[1], c[2]) + ' ' + (i / n * 100).toFixed(2) + '%');
    }
    return 'linear-gradient(90deg, ' + stops.join(', ') + ')';
  }
  C.hueGradient = hueGradient;
  /** A number slider's track for a param's `gradient` (ParamSpec: colors spread evenly from min to max). */
  function stopsGradient(stops) {
    var list = Array.isArray(stops) ? stops.filter(function (c) { return typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c); }) : [];
    if (list.length < 2) return undefined;
    return 'linear-gradient(90deg, ' + list.map(function (c, i) { return c + ' ' + (i / (list.length - 1) * 100).toFixed(2) + '%'; }).join(', ') + ')';
  }
  C.stopsGradient = stopsGradient;

  function stepOf(spec) {
    if (typeof spec.step === 'number' && spec.step > 0) return spec.step;
    var span = (typeof spec.max === 'number' ? spec.max : 1) - (typeof spec.min === 'number' ? spec.min : 0);
    return span > 20 ? 1 : (span > 2 ? 0.1 : 0.01);
  }

  function labelOf(spec) { return spec.label || D.humanize(spec.key); }

  var defaultsCache = Object.create(null);
  function defaultsOf(def) {
    return defaultsCache[def.type] || (defaultsCache[def.type] = LS.params.defaults(def));
  }

  function shortcutTitle(text, key) { return text + (key ? '  (' + key + ')' : ''); }

  // ---------------------------------------------------------------------------
  // Colour picking: LS.pick targets -> accessories and eyedroppers
  // ---------------------------------------------------------------------------
  var RECENT_KEY = 'chimerafx.recentColors';
  var MSG_GREY = 'Pick a more colorful spot';
  var activePick = null;   // { toolId, targetId, session }: a pick started from this panel (or the I key)

  function hasViewer() { return !!(UI.viewer && typeof UI.viewer.startEyedropper === 'function'); }
  function same(a, b) { return LS.util.stableStringify(a) === LS.util.stableStringify(b); }

  /**
   * What a tool's pick targets give the panel (pure; from LS.pick.targetsOf(def)):
   *  { primary (the I key's target), neutralize (tool level: the White balance row),
   *    swatches: { key: target }, hues: { key: target } (hue and hueOffset),
   *    wheels: { key: { neutralize, wheel } }, count }
   */
  function pickPlan(def) {
    var plan = { primary: null, neutralize: null, swatches: {}, hues: {}, wheels: {}, count: 0 };
    if (!def || !LS.pick) return plan;
    var list = LS.pick.targetsOf(def);
    plan.primary = list[0] || null;
    plan.count = list.length;
    list.forEach(function (t) {
      if (t.kind === 'neutralize' && !t.key) plan.neutralize = t;
      else if (t.kind === 'color') plan.swatches[t.key] = t;
      else if (t.kind === 'hue' || t.kind === 'hueOffset') plan.hues[t.key] = t;
      else if (t.kind === 'neutralize' || t.kind === 'wheel') {
        var w = plan.wheels[t.key] || (plan.wheels[t.key] = { neutralize: null, wheel: null });
        w[t.kind] = t;
      }
    });
    return plan;
  }
  C.pickPlan = pickPlan;

  /** A target of def: a targetsOf entry, its id ('shadows:wheel'), a param key, or null (the primary). */
  function findTarget(def, ref) {
    var list = LS.pick ? LS.pick.targetsOf(def) : [];
    if (ref === null || ref === undefined) return list[0] || null;
    var id = typeof ref === 'string' ? ref : ref.id, i;
    for (i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    for (i = 0; i < list.length; i++) if (list[i].key === id) return list[i];
    return null;
  }

  /** The eyedropper hint for a target (shown in the viewer while the pick runs). */
  function pickInstruction(t) {
    if (t.kind === 'neutralize') return t.key ? 'Click something that should be neutral gray' : 'Click something that should be white or gray';
    if (t.kind === 'hue' && t.spread) return 'Click or drag across the colors to select';
    if (t.kind === 'hueOffset') return 'Click the color to shift toward';
    if (t.kind === 'wheel') return 'Click a color to tint toward';
    return 'Click a color in the image';
  }
  C.pickInstruction = pickInstruction;
  function targetLabel(t) { return t.kind === 'neutralize' && !t.key ? 'White balance' : (t.label || D.humanize(t.key || '')); }
  function dropTitle(t, plan) {
    var text = t.kind === 'neutralize' ? pickInstruction(t) : 'Pick ' + targetLabel(t) + ' from the image';
    return shortcutTitle(text, plan && plan.primary && plan.primary.id === t.id ? 'I' : '');
  }

  /**
   * Resolves a picked colour for target `ref` of tool `toolId` (LS.pick.resolvePick) into the
   * patch to apply, always over the target's own keys (so a drag's edits merge into one undo
   * step). { target, patch, changed, note } — patch null when the colour gives nothing.
   */
  function resolvePick(toolId, ref, sample) {
    var tool = S.getTool(toolId), def = tool && S.def(tool);
    var t = def && LS.pick ? findTarget(def, ref) : null;
    var res = { target: t, patch: null, changed: false, note: null };
    if (!t || sample === null || sample === undefined) return res;
    var r = LS.pick.resolvePick(def, t, sample, tool.params);
    if (!r) return res;
    var keys = t.keys && t.keys.length ? t.keys : Object.keys(r.patch), patch = {};
    keys.forEach(function (k) { patch[k] = Object.prototype.hasOwnProperty.call(r.patch, k) ? r.patch[k] : S.clone(tool.params[k]); });
    Object.keys(r.patch).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(patch, k)) patch[k] = r.patch[k]; });
    res.patch = patch;
    res.changed = Object.keys(patch).some(function (k) { return !same(patch[k], tool.params[k]); });
    res.note = r.note || null;
    return res;
  }

  /**
   * Applies a picked colour (a renderer sample, '#rrggbb', or a drag's list of samples) to target
   * `ref` of tool `toolId`: one S.setParams (source 'pick'; final edits commit an undo step,
   * non-final ones coalesce). Nothing is written when nothing changes (opts.force: write anyway,
   * to close a drag's open undo step). Returns { ok, patch, changed, note, message } — message:
   * what to tell the user ('Pick a more colorful spot', the resolver's note), or null.
   */
  function applyPick(toolId, ref, sample, opts) {
    opts = opts || {};
    var final = opts.final !== false;
    var res = resolvePick(toolId, ref, sample);
    if (!res.patch) return { ok: false, patch: null, changed: false, note: null, message: final && res.target ? MSG_GREY : null };
    if (res.changed || opts.force) S.setParams(toolId, res.patch, { final: final, source: 'pick' });
    // "Already neutral" only when nothing changed at all (a drag's live edits, opts.force, did).
    var message = final ? (res.note || (!res.changed && !opts.force && res.target.kind === 'neutralize' ? 'Already neutral' : null)) : null;
    return { ok: true, patch: res.patch, changed: res.changed, note: res.note, message: message };
  }
  C.applyPick = applyPick;

  /**
   * Eyedropper callbacks for one target: non-final samples (a drag) apply live and merge into
   * one undo step, the final one commits it (and says what happened); a cancelled drag puts the
   * target's params back. { onSample(sample, { final }), onCancel() }
   */
  function pickHandlers(toolId, ref) {
    var before = null, live = false;
    function current(t) {
      var tool = S.getTool(toolId), out = {};
      (t.keys && t.keys.length ? t.keys : [t.key]).forEach(function (k) { out[k] = tool ? S.clone(tool.params[k]) : undefined; });
      return out;
    }
    return {
      onSample: function (sample, info) {
        var final = !info || info.final !== false;
        var tool = S.getTool(toolId), t = tool && findTarget(S.def(tool), ref);
        if (!t) return;
        if (!final) {
          if (!live) before = current(t);
          var lr = applyPick(toolId, t, sample, { final: false, force: live });
          if (lr.ok && lr.changed) live = true;
          return;
        }
        var res = applyPick(toolId, t, sample, { final: true, force: live }), message = res.message;
        if (!res.ok && live) { // a drag that ended on a grey: keep what it shows
          S.setParams(toolId, current(t), { final: true, source: 'pick' });
          message = null;
        }
        live = false;
        before = null;
        if (message) D.toast(message, { kind: res.ok ? 'info' : 'warn' });
        if (res.ok && t.kind === 'color' && UI.widgets && UI.widgets.recentColors) UI.widgets.recentColors.push(res.patch[t.key], RECENT_KEY);
      },
      onCancel: function () {
        var tool = S.getTool(toolId);
        // Put the drag's edits back, unless that already happened (an undo during the drag):
        // a write then would be a step that changes nothing, and it would clear the redo stack.
        if (live && before && tool && Object.keys(before).some(function (k) { return !same(before[k], tool.params[k]); })) {
          S.setParams(toolId, before, { final: true, source: 'pick' });
        }
        live = false;
        before = null;
      }
    };
  }
  C.pickHandlers = pickHandlers;

  /** UI.viewer.startEyedropper options for a target. */
  function pickOptions(toolId, def, t, plan) {
    var hooks = pickHandlers(toolId, t);
    return {
      title: def.name + ' · ' + targetLabel(t),
      label: pickInstruction(t),
      buttonTitle: dropTitle(t, plan),
      from: t.from,
      toolId: toolId,
      multi: t.kind === 'hue' && !!t.spread,
      onSample: hooks.onSample,
      onCancel: hooks.onCancel
    };
  }

  /** Starts the eyedropper for target `ref` (null: the primary) of tool `toolId`; again on the same target cancels it. */
  function startPick(toolId, ref) {
    if (!hasViewer()) return null;
    var tool = S.getTool(toolId), def = tool && S.def(tool);
    var t = def ? findTarget(def, ref) : null;
    if (!t) return null;
    if (activePick && activePick.toolId === toolId && activePick.targetId === t.id) { cancelPick(); return null; }
    var opts = pickOptions(toolId, def, t, pickPlan(def)), session = null;
    opts.onEnd = function () {
      if (activePick && activePick.session === session) { activePick = null; paintActivePick(); }
    };
    session = UI.viewer.startEyedropper(opts);
    if (session && (typeof session.active !== 'function' || session.active())) {
      activePick = { toolId: toolId, targetId: t.id, session: session };
      paintActivePick();
    }
    return session;
  }
  C.startPick = startPick;
  function cancelPick() {
    if (!activePick) return;
    var s = activePick.session;
    activePick = null;
    paintActivePick();
    try { s.cancel(); } catch (e) { /* ignore */ }
  }
  C.cancelPick = cancelPick;
  function paintActivePick() {
    if (!cur) return;
    cur.acc.forEach(function (a) {
      if (a.setActive) a.setActive(!!activePick && activePick.toolId === cur.toolId && a.ids.indexOf(activePick.targetId) >= 0);
    });
  }
  function registerAcc(a) { if (cur) cur.acc.push(a); return a; }
  function syncAccessories(tool) {
    if (!cur) return;
    cur.acc.forEach(function (a) { if (a.sync) { try { a.sync(tool); } catch (e) { if (window.console) console.error(e); } } });
  }

  /** Writes popover edits: live ones coalesce, the final one commits (skipped when nothing changed). */
  function patcher(toolId) {
    var live = false;
    return function (patch, final) {
      var tool = S.getTool(toolId);
      if (!tool || !patch) return;
      var changed = Object.keys(patch).some(function (k) { return !same(patch[k], tool.params[k]); });
      if (changed || (final && live)) S.setParams(toolId, patch, { final: !!final, source: 'pick' });
      live = final ? false : (live || changed);
    };
  }

  // Hue targets: the popover works in absolute hues; a hueOffset target shows base + offset.
  function baseHue(t, params) { return t.base ? (+params[t.base] || 0) : 0; }
  function hueValue(t, params) {
    if (t.kind === 'hueOffset') return { hue: baseHue(t, params) + (+params[t.key] || 0), amount: null };
    return { hue: +params[t.key] || 0, amount: t.amount ? +params[t.amount] : null };
  }
  function hueColor(t, params) {
    var v = hueValue(t, params), W = UI.widgets || {};
    if (W.hueChipColor) return W.hueChipColor(v.hue, v.amount);
    return LS.pick.hsvToHex(v.hue, v.amount === null || !isFinite(v.amount) ? 0.8 : Math.max(0.15, Math.min(1, v.amount)), 0.95);
  }
  /** The params a hue popover value ({ hue, amount }) writes. */
  function huePatch(def, t, v, params) {
    var spec = S.findSpec(def, t.key), out = {};
    if (t.kind === 'hueOffset') {
      out[t.key] = D.clamp(Math.round(LS.util.angleDiff(v.hue, baseHue(t, params))), spec.min, spec.max);
      return out;
    }
    var hue = Math.round(v.hue);
    if (spec.max - spec.min >= 360 && (hue < spec.min || hue > spec.max)) hue = LS.util.wrapDeg(hue - spec.min) + spec.min;
    out[t.key] = D.clamp(hue, spec.min, spec.max);
    if (t.amount && v.amount !== null && v.amount !== undefined && isFinite(v.amount)) out[t.amount] = D.clamp(Math.round(v.amount * 100) / 100, 0, 1);
    return out;
  }
  C.huePatch = huePatch;
  /** The hue track of an offset slider, drawn around the hue it shifts from. */
  function offsetGradient(t, params) {
    var b = baseHue(t, params);
    return hueGradient({ min: b + t.range[0], max: b + t.range[1] });
  }

  /** Hue accessory: a chip (opens the hue popover) and an eyedropper, beside the hue slider. */
  function hueAccessory(tool, def, t, plan) {
    var toolId = tool.id, W = UI.widgets;
    var a = { ids: [t.id], target: t, pop: null, slider: null, base: baseHue(t, tool.params) };
    a.chip = W.colorChip({ value: hueColor(t, tool.params), title: targetLabel(t) + ': choose a hue', onClick: function () { toggleHuePopover(a, toolId, def); } });
    a.drop = hasViewer() ? W.dropper({ title: dropTitle(t, plan), onClick: function () { startPick(toolId, t); } }) : null;
    a.els = [a.chip.el, a.drop && a.drop.el];
    a.sync = function (tl) {
      a.chip.setValue(hueColor(t, tl.params));
      if (a.pop) a.pop.sync(hueValue(t, tl.params));
      var b = baseHue(t, tl.params);
      if (t.kind === 'hueOffset' && b !== a.base && a.slider && a.slider.setGradient) { a.base = b; a.slider.setGradient(offsetGradient(t, tl.params)); }
    };
    a.setActive = function (on) { if (a.drop) a.drop.setActive(on); };
    a.destroy = function () { if (a.pop) a.pop.close(false); a.chip.destroy(); if (a.drop) a.drop.destroy(); };
    return a;
  }
  function toggleHuePopover(a, toolId, def) {
    if (a.pop) { a.pop.close(true); return; }
    var tool = S.getTool(toolId);
    if (!tool) return;
    var t = a.target, v = hueValue(t, tool.params), dflt = defaultsOf(def), put = patcher(toolId);
    var range = t.kind === 'hueOffset' ? [baseHue(t, tool.params) + t.range[0], baseHue(t, tool.params) + t.range[1]] : t.range;
    var defVal = t.kind === 'hueOffset' ? { hue: baseHue(t, tool.params) + (+dflt[t.key] || 0) } : { hue: dflt[t.key], amount: t.amount ? dflt[t.amount] : null };
    a.pop = UI.widgets.colorPopover({
      anchor: a.chip.el, title: targetLabel(t), mode: 'hue', hueRange: range, value: v, defaultValue: defVal,
      eyedropper: hasViewer() ? pickOptions(toolId, def, t, pickPlan(def)) : false, recentKey: RECENT_KEY,
      onInput: function (val, info) {
        var tl = S.getTool(toolId);
        if (tl) put(huePatch(def, t, val, tl.params), !!info.final);
      },
      onClose: function () { a.pop = null; a.chip.setExpanded(false); }
    });
    a.chip.setExpanded(true);
  }

  /** Wheel accessory: an eyedropper in the wheel's head with a menu: pick something neutral, pick a tint, choose a tint. */
  function wheelAccessory(tool, def, spec, wt, plan) {
    var toolId = tool.id, W = UI.widgets, name = labelOf(spec);
    var a = { ids: [wt.neutralize && wt.neutralize.id, wt.wheel && wt.wheel.id].filter(Boolean), pop: null };
    a.drop = W.dropper({
      title: name + ': neutralize or tint from a color' + (plan.primary && a.ids.indexOf(plan.primary.id) >= 0 ? '  (I: neutralize)' : ''),
      onClick: function () {
        if (activePick && activePick.toolId === toolId && a.ids.indexOf(activePick.targetId) >= 0) { cancelPick(); return; }
        var items = [{ header: name }];
        if (wt.neutralize && hasViewer()) {
          items.push({ label: 'Pick something neutral', title: pickInstruction(wt.neutralize), hint: plan.primary && plan.primary.id === wt.neutralize.id ? 'I' : null,
            onSelect: function () { startPick(toolId, wt.neutralize); } });
        }
        if (wt.wheel) {
          if (hasViewer()) items.push({ label: 'Pick a color to tint toward', title: pickInstruction(wt.wheel), onSelect: function () { startPick(toolId, wt.wheel); } });
          items.push({ label: 'Choose a tint color…', onSelect: function () { openWheelPopover(a, toolId, def, wt.wheel); } });
        }
        D.menu(a.drop.el, items);
      }
    });
    a.el = a.drop.el;
    a.setActive = function (on) { a.drop.setActive(on); };
    a.destroy = function () { if (a.pop) a.pop.close(false); a.drop.destroy(); };
    return a;
  }
  function openWheelPopover(a, toolId, def, t) {
    var tool = S.getTool(toolId);
    if (!tool || !LS.pick) return;
    var put = patcher(toolId);
    // The popover keeps the colour chosen; the wheel takes that colour's place on it (LS.pick.wheelFromColor).
    a.pop = UI.widgets.colorPopover({
      anchor: a.drop.el, title: targetLabel(t) + ' tint', mode: 'color', value: LS.pick.wheelColor(tool.params[t.key]),
      eyedropper: hasViewer() ? pickOptions(toolId, def, t, pickPlan(def)) : false, recentKey: RECENT_KEY,
      onInput: function (hex, info) { put(resolvePick(toolId, t, hex).patch, !!info.final); },
      onClose: function () { a.pop = null; }
    });
  }

  /** The White balance row (a tool-level neutralize target, e.g. Warm / Cool). */
  function neutralRow(tool, def, t, plan) {
    var a = { ids: [t.id] };
    a.drop = UI.widgets.dropper({ text: 'Pick', title: dropTitle(t, plan), onClick: function () { startPick(tool.id, t); } });
    // Its text is just "Pick": the accessible name says what it picks (the title only describes it).
    a.drop.el.setAttribute('aria-label', 'Pick white balance from the image' + (plan && plan.primary && plan.primary.id === t.id ? ' (I)' : ''));
    a.el = h('div', { class: 'gx-w ctl-pick' }, h('span', { class: 'ctl-pick-label', title: pickInstruction(t) }, 'White balance'), a.drop.el);
    a.setActive = function (on) { a.drop.setActive(on); };
    a.destroy = function () { a.drop.destroy(); };
    return a;
  }

  // ---------------------------------------------------------------------------
  // Fallback widgets (only used if UI.widgets lacks a factory)
  // ---------------------------------------------------------------------------
  function fallbackWidget(spec, label, value, onInput) {
    var el, setValue = function () {};
    var lab = h('span', { class: 'fb-label' }, label);
    switch (spec.type) {
      case 'number': {
        var min = typeof spec.min === 'number' ? spec.min : 0, max = typeof spec.max === 'number' ? spec.max : 1;
        var range = h('input', { type: 'range', min: min, max: max, step: stepOf(spec), value: value });
        var num = h('input', { type: 'number', class: 'field fb-num', min: min, max: max, step: stepOf(spec), value: value });
        range.addEventListener('input', function () { num.value = range.value; onInput(+range.value, { final: false }); });
        range.addEventListener('change', function () { onInput(+range.value, { final: true }); });
        num.addEventListener('change', function () { range.value = num.value; onInput(+num.value, { final: true }); });
        el = h('div', { class: 'fb fb-number' }, lab, range, num);
        setValue = function (v) { range.value = v; num.value = v; };
        break;
      }
      case 'bool': {
        var cb = h('input', { type: 'checkbox', checked: !!value });
        cb.addEventListener('change', function () { onInput(cb.checked, { final: true }); });
        el = h('label', { class: 'fb fb-bool' }, cb, lab);
        setValue = function (v) { cb.checked = !!v; };
        break;
      }
      case 'choice': {
        var sel = h('select', { class: 'field' }, (spec.options || []).map(function (o) { return h('option', { value: o.value }, o.label || o.value); }));
        sel.value = value;
        sel.addEventListener('change', function () { onInput(sel.value, { final: true }); });
        el = h('label', { class: 'fb fb-choice' }, lab, sel);
        setValue = function (v) { sel.value = v; };
        break;
      }
      case 'color': {
        var col = h('input', { type: 'color', value: value || '#808080' });
        col.addEventListener('input', function () { onInput(col.value, { final: false }); });
        col.addEventListener('change', function () { onInput(col.value, { final: true }); });
        el = h('label', { class: 'fb fb-color' }, lab, col);
        setValue = function (v) { col.value = v; };
        break;
      }
      case 'wheel':
      case 'point': {
        var ka = spec.type === 'wheel' ? 'angle' : 'x', kb = spec.type === 'wheel' ? 'amount' : 'y';
        var a = h('input', { type: 'number', class: 'field fb-num', step: spec.type === 'wheel' ? 1 : 0.01, value: value ? value[ka] : 0 });
        var b = h('input', { type: 'number', class: 'field fb-num', step: 0.01, value: value ? value[kb] : 0 });
        var send = function () { var o = {}; o[ka] = +a.value; o[kb] = +b.value; onInput(o, { final: true }); };
        a.addEventListener('change', send); b.addEventListener('change', send);
        el = h('div', { class: 'fb fb-pair' }, lab, h('span', { class: 'fb-k' }, ka), a, h('span', { class: 'fb-k' }, kb), b);
        setValue = function (v) { if (v) { a.value = v[ka]; b.value = v[kb]; } };
        break;
      }
      case 'lut': {
        var name = h('span', { class: 'fb-lutname' }, value ? (value.title || ('LUT ' + value.size)) : 'None');
        var load = h('button', { type: 'button', class: 'btn btn-sm' }, 'Load .cube…');
        var clear = h('button', { type: 'button', class: 'btn btn-sm' }, 'Clear');
        load.addEventListener('click', function () {
          UI.host.openFile({ accept: ['.cube'] }).then(function (f) {
            if (!f) return;
            try { onInput(LS.lut.packCube(LS.lut.parseCube(f.text)), { final: true }); }
            catch (e) { D.toast('Could not read ' + f.name + ': ' + e.message, { kind: 'error' }); }
          });
        });
        clear.addEventListener('click', function () { onInput(null, { final: true }); });
        el = h('div', { class: 'fb fb-lut' }, lab, name, load, clear);
        setValue = function (v) { name.textContent = v ? (v.title || ('LUT ' + v.size)) : 'None'; };
        break;
      }
      case 'curve':
        el = h('div', { class: 'fb fb-curve' }, lab, h('span', { class: 'muted' }, ' — curve editor unavailable'));
        break;
      default: {
        var t = h('input', { type: 'text', class: 'field', value: value === undefined ? '' : String(value) });
        t.addEventListener('change', function () { onInput(t.value, { final: true }); });
        el = h('label', { class: 'fb fb-text' }, lab, t);
        setValue = function (v) { t.value = v === undefined ? '' : String(v); };
      }
    }
    return { el: el, setValue: setValue, destroy: function () {}, fallback: true };
  }

  // ---------------------------------------------------------------------------
  // Widget factory
  // ---------------------------------------------------------------------------
  function makeWidget(tool, def, spec, opts) {
    opts = opts || {};
    var W = UI.widgets || {};
    var id = tool.id, key = spec.key;
    var label = opts.label || labelOf(spec);
    var value = tool.params[key];
    var dflt = defaultsOf(def)[key];
    function input(v, info) {
      S.setParam(id, key, v, { final: !!(info && info.final), source: 'controls' });
    }
    function change(v) {
      S.setParam(id, key, v, { final: true, source: 'controls' });
    }
    var w = null;
    var plan = cur && cur.plan;
    try {
      switch (spec.type) {
        case 'number':
          if (W.slider) {
            var ht = plan && !opts.compact && W.colorChip ? plan.hues[key] : null;
            var hacc = ht ? hueAccessory(tool, def, ht, plan) : null;
            w = W.slider({
              label: label,
              min: typeof spec.min === 'number' ? spec.min : 0,
              max: typeof spec.max === 'number' ? spec.max : Math.max(1, Math.abs(value) * 2),
              step: stepOf(spec), value: value, defaultValue: dflt, unit: spec.unit, display: spec.display,
              hint: spec.hint, gradient: ht && ht.kind === 'hueOffset' ? offsetGradient(ht, tool.params) : (isHue(spec) ? hueGradient(spec) : stopsGradient(spec.gradient)),
              compact: !!opts.compact, accessory: hacc ? hacc.els : null, onInput: input
            });
            if (hacc) { hacc.slider = w; registerAcc(hacc); }
          }
          break;
        case 'bool':
          if (W.toggle) w = W.toggle({ label: label, value: !!value, hint: spec.hint, onChange: function (b) { change(!!b); } });
          break;
        case 'choice':
          if (W.choice) w = W.choice({ label: label, options: spec.options || [], value: value, hint: spec.hint, onChange: change });
          break;
        case 'color':
          if (W.colorSwatch) {
            var ct = plan ? plan.swatches[key] : null;
            w = W.colorSwatch({
              label: label, value: value, hint: spec.hint, defaultValue: dflt, recentKey: RECENT_KEY,
              eyedropper: ct && hasViewer() ? pickOptions(id, def, ct, plan) : false, onInput: input
            });
            if (ct) {
              var sw = w;
              registerAcc({ ids: [ct.id], setActive: function (on) { if (sw.setDropActive) sw.setDropActive(on); } });
            }
          }
          break;
        case 'wheel':
          if (W.colorWheel) {
            var wt = plan && W.dropper ? plan.wheels[key] : null;
            var wacc = wt ? wheelAccessory(tool, def, spec, wt, plan) : null;
            w = W.colorWheel({ label: label, value: value, hint: spec.hint, size: opts.size || 120, actions: wacc ? wacc.el : null, onInput: input });
            if (wacc) registerAcc(wacc);
          }
          break;
        case 'curve':
          if (W.curveEditor) w = W.curveEditor({ label: label, value: value, onInput: input });
          break;
        case 'point':
          if (W.pointField) w = W.pointField({ label: label, value: value, hint: spec.hint, onInput: input });
          break;
        case 'lut':
          if (W.lutField) {
            w = W.lutField({
              label: label, value: value, hint: spec.hint, toolId: id,
              // Clear, Load .cube… and a dropped .cube (Browse… edits the tool through UI.luts).
              onInput: function (packed) {
                var t = S.getTool(id);
                if (!t) return;
                var nameSpec = S.findSpec(def, 'name'), vals = {};
                vals[key] = packed || null;
                // The chip label follows the LUT unless the user named it: an empty name or the
                // previous LUT's title is replaced.
                var prev = t.params[key], prevTitle = prev && typeof prev.title === 'string' ? prev.title : '';
                if (nameSpec && nameSpec.type === 'text' && (!t.params.name || t.params.name === prevTitle)) vals.name = packed && packed.title ? String(packed.title) : '';
                if (!Object.keys(vals).some(function (k) { return !same(vals[k], t.params[k]); })) return;
                // Always an undo step of its own: a click on Clear also closes an open LUT browser,
                // whose session must stay one step (one undo goes back to the LUT picked last).
                S.setParams(id, vals, { final: true, source: 'controls', newStep: true });
              }
            });
          }
          break;
        case 'text':
          if (W.textField) w = W.textField({ label: label, value: value === undefined ? '' : String(value), hint: spec.hint, onInput: input });
          break;
        default:
          break;
      }
    } catch (err) {
      if (window.console) console.error('[ChimeraFX] widget for ' + def.type + '.' + key + ' failed:', err);
      w = null;
    }
    if (!w || !w.el) w = fallbackWidget(spec, label, value, function (v, info) { S.setParam(id, key, v, { final: !!(info && info.final), source: 'controls' }); });
    // Factories show `hint` on their label; only the curve editor and native fallbacks need it on the root.
    if (spec.hint && w.el && !w.el.getAttribute('title') && (w.fallback || spec.type === 'curve')) w.el.setAttribute('title', spec.hint);
    return w;
  }

  // ---------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------
  function register(key, spec, widget, rowEl) {
    cur.widgets[key] = widget;
    cur.rows[key] = rowEl;
    cur.specs[key] = spec;
    if (spec.type === 'curve') cur.curves.push(widget);
  }

  function paramRow(tool, def, spec) {
    var w = makeWidget(tool, def, spec);
    var el = h('div', { class: 'ctl-row ctl-' + spec.type, 'data-key': spec.key }, w.el);
    register(spec.key, spec, w, el);
    return el;
  }

  function wheelLayout(count) {
    // offsetWidth minus a fixed scrollbar allowance: the result must not change when the
    // pane's scrollbar appears after the content is added (that would flip the layout).
    var avail = (root && root.offsetWidth ? root.offsetWidth : 330) - 10 - 28;
    var cols = count >= 3 && avail >= 288 ? 3 : (count >= 2 && avail >= 196 ? 2 : 1);
    var size = Math.floor((avail - (cols - 1) * 10) / cols) - 4;
    return { cols: cols, size: D.clamp(size, 78, cols === 1 ? 176 : 132) };
  }

  function levelLabel(wheelSpec, levelSpec) {
    var wl = labelOf(wheelSpec), ll = labelOf(levelSpec);
    if (ll.toLowerCase().indexOf(wl.toLowerCase()) === 0 && ll.length > wl.length + 1) {
      ll = ll.slice(wl.length).trim();
      ll = ll.charAt(0).toUpperCase() + ll.slice(1);
    }
    return ll;
  }

  /** Signature of the wheel layouts the current panel width calls for ('' when there are no wheels). */
  function layoutSig() {
    if (!cur || !cur.wheelCounts.length) return '';
    return cur.wheelCounts.map(function (n) { var l = wheelLayout(n); return n + ':' + l.cols + 'x' + l.size; }).join('|');
  }

  function wheelGrid(tool, def, wheels) {
    var lay = wheelLayout(wheels.length);
    if (cur) cur.wheelCounts.push(wheels.length);
    var grid = h('div', { class: 'wheel-grid', style: { gridTemplateColumns: 'repeat(' + lay.cols + ', minmax(0, 1fr))' } });
    wheels.forEach(function (spec) {
      var w = makeWidget(tool, def, spec, { size: lay.size });
      var cell = h('div', { class: 'wheel-cell', 'data-key': spec.key }, w.el);
      register(spec.key, spec, w, cell);
      var lv = S.findSpec(def, spec.key + 'Level');
      if (lv && lv.type === 'number') {
        var lw = makeWidget(tool, def, lv, { label: levelLabel(spec, lv), compact: lay.cols === 1 });
        var lrow = h('div', { class: 'wheel-level', 'data-key': lv.key }, lw.el);
        register(lv.key, lv, lw, lrow);
        cell.appendChild(lrow);
      }
      grid.appendChild(cell);
    });
    return grid;
  }

  function moreSection(body) {
    var btn = h('button', { type: 'button', class: 'more-toggle', 'aria-expanded': moreOpen ? 'true' : 'false' },
      h('span', { class: 'more-chev' }, D.icon('chevronRight', 12)), h('span', null, 'More'));
    var wrap = h('div', { class: ['ctl-more', moreOpen && 'is-open'] }, btn, body);
    btn.addEventListener('click', function () {
      moreOpen = !moreOpen;
      wrap.classList.toggle('is-open', moreOpen);
      btn.setAttribute('aria-expanded', moreOpen ? 'true' : 'false');
    });
    return wrap;
  }

  function buildParams(tool, def) {
    var main = h('div', { class: 'ctl-params' });
    var adv = h('div', { class: 'ctl-more-body' });
    var consumed = Object.create(null);
    // A tool-level neutralize target (Warm / Cool): the White balance eyedropper comes first.
    if (cur && cur.plan && cur.plan.neutralize && hasViewer() && UI.widgets && UI.widgets.dropper) {
      main.appendChild(registerAcc(neutralRow(tool, def, cur.plan.neutralize, cur.plan)).el);
    }
    def.params.forEach(function (s) {
      if (s.type !== 'wheel') return;
      var lv = S.findSpec(def, s.key + 'Level');
      if (lv && lv.type === 'number') consumed[lv.key] = true;
    });
    var mainWheels = def.params.filter(function (s) { return s.type === 'wheel' && !s.advanced; });
    var advWheels = def.params.filter(function (s) { return s.type === 'wheel' && s.advanced; });
    var mainWheelsDone = false, advWheelsDone = false;
    def.params.forEach(function (spec) {
      if (consumed[spec.key]) return;
      if (spec.type === 'wheel') {
        if (!spec.advanced && !mainWheelsDone) { main.appendChild(wheelGrid(tool, def, mainWheels)); mainWheelsDone = true; }
        else if (spec.advanced && !advWheelsDone) { adv.appendChild(wheelGrid(tool, def, advWheels)); advWheelsDone = true; }
        return;
      }
      (spec.advanced ? adv : main).appendChild(paramRow(tool, def, spec));
    });
    var out = [main];
    if (adv.childNodes.length) out.push(moreSection(adv));
    if (!def.params.length) out.push(h('p', { class: 'ctl-note' }, 'This tool has no settings.'));
    return h('div', { class: 'ctl-body' }, out);
  }

  function iconButton(icon, title, onClick, extraClass) {
    var b = h('button', { type: 'button', class: ['icon-btn', extraClass], title: title, 'aria-label': title }, D.icon(icon, 16));
    b.addEventListener('click', onClick);
    return b;
  }

  function buildHeader(tool, def) {
    var id = tool.id;
    var eye = iconButton(tool.enabled === false ? 'eyeOff' : 'eye', shortcutTitle('Enable / disable', 'E'), function () { S.toggleTool(id); }, 'ctl-eye');
    var reset = iconButton('reset', 'Reset all settings', function () { S.resetTool(id); });
    var dup = iconButton('duplicate', shortcutTitle('Duplicate', MOD + 'D'), function () { S.duplicateTool(id); });
    var del = iconButton('trash', shortcutTitle('Remove', '⌫'), function () { S.removeTool(id); }, 'is-danger');
    var stageCtl;
    var stages = LS.allowedStages(def); // home stages, then Top
    if (stages.length > 1) {
      stageCtl = h('select', { class: 'stage-select', title: 'Move to another stage (Top: above everything, at full strength)', 'aria-label': 'Stage' },
        stages.map(function (sid) { return h('option', { value: sid }, S.stageLabel(sid)); }));
      stageCtl.value = tool.stage;
      stageCtl.addEventListener('change', function () {
        if (!S.moveTool(id, stageCtl.value)) stageCtl.value = (S.getTool(id) || tool).stage;
      });
    } else {
      stageCtl = h('span', { class: 'stage-label' }, S.stageLabel(tool.stage));
    }
    var note = h('div', { class: 'ctl-disabled-note' }, D.icon('eyeOff', 13), h('span', null, 'Disabled — this tool is skipped. Press E to enable.'));
    var head = h('div', { class: ['ctl-head', tool.enabled === false && 'is-disabled'] },
      h('div', { class: 'ctl-title-row' },
        h('span', { class: 'ctl-icon' }, D.toolIcon(def.icon, 18)),
        h('div', { class: 'ctl-titles' },
          h('div', { class: 'ctl-name', title: def.name }, def.name),
          h('div', { class: 'ctl-sub' }, h('span', { class: 'stage-dot stage-' + tool.stage }), stageCtl, h('span', { class: 'ctl-group' }, def.group || ''))),
        h('div', { class: 'ctl-actions' }, eye, reset, dup, del)),
      def.description ? h('p', { class: 'ctl-desc' }, def.description) : null,
      note);
    cur.head = { el: head, eye: eye, stage: stageCtl };
    return head;
  }

  function updateHeader(tool) {
    if (!cur || !cur.head) return;
    var off = tool.enabled === false;
    cur.head.el.classList.toggle('is-disabled', off);
    D.empty(cur.head.eye).appendChild(D.icon(off ? 'eyeOff' : 'eye', 16));
    cur.head.eye.setAttribute('aria-pressed', off ? 'false' : 'true');
    if (cur.head.stage && cur.head.stage.tagName === 'SELECT') cur.head.stage.value = tool.stage;
    var dot = D.$('.stage-dot', cur.head.el);
    if (dot) dot.className = 'stage-dot stage-' + tool.stage;
  }

  function emptyState() {
    // What the chain strip shows: the active pass and the Top group.
    var pass = S.pass();
    var n = (pass && pass.tools ? pass.tools.length : 0) + (S.look ? LS.look.topTools(S.look).length : 0);
    var total = S.look ? LS.look.allTools(S.look).length : 0;
    var browse = h('button', { type: 'button', class: 'btn btn-sm' }, D.icon('plus', 14), h('span', null, 'Browse tools'));
    browse.addEventListener('click', function () { S.emit('showTools'); });
    var title, text;
    if (n) {
      title = 'No tool selected';
      text = 'Click a tool in the chain below to adjust it.';
    } else if (total) {
      title = 'This pass is empty';
      text = 'Add tools from the library to stack them in “' + (pass ? pass.name : 'this pass') + '”: Subject → Matte → Lens → Camera → Post. Tools in Top apply to the whole look.';
    } else {
      title = 'Start building a look';
      text = 'Add tools from the library and stack them along the light path: Subject → Matte → Lens → Camera → Post, with Top for anything that should sit above it all at full strength. A look can also stack several passes, each blended in at its own opacity. Looks you save appear on the left.';
    }
    return h('div', { class: 'ctl-empty' },
      h('div', { class: 'ctl-empty-icon' }, D.icon('sliders', 28)),
      h('div', { class: 'ctl-empty-title' }, title),
      h('p', { class: 'ctl-empty-text' }, text),
      browse);
  }

  function destroyCurrent() {
    if (!cur) return;
    cur.acc.forEach(function (a) { if (a.destroy) { try { a.destroy(); } catch (e) { /* ignore */ } } });
    Object.keys(cur.widgets).forEach(function (k) {
      var w = cur.widgets[k];
      if (w && w.destroy) { try { w.destroy(); } catch (e) { /* ignore */ } }
    });
    cur = null;
  }

  function render() {
    if (!root) return;
    destroyCurrent();
    var scroll = root.scrollTop;
    D.empty(root);
    var tool = S.selectedTool();
    if (!tool) { root.appendChild(emptyState()); return; }
    var def = S.def(tool);
    if (!def) { root.appendChild(h('div', { class: 'ctl-empty' }, 'Unknown tool “' + tool.type + '”.')); return; }
    cur = { toolId: tool.id, type: tool.type, widgets: Object.create(null), rows: Object.create(null), specs: Object.create(null), curves: [], head: null, wheelCounts: [], layout: '',
      plan: pickPlan(def), acc: [] };
    root.appendChild(buildHeader(tool, def));
    root.appendChild(buildParams(tool, def));
    paintActivePick();
    cur.layout = layoutSig();
    syncVisibility(tool);
    feedHistogram();
    root.scrollTop = cur && C._lastTool === tool.id ? scroll : 0;
    C._lastTool = tool.id;
  }
  C.render = render;

  // ---------------------------------------------------------------------------
  // Sync with state
  // ---------------------------------------------------------------------------
  function syncValues(tool, keys) {
    Object.keys(cur.widgets).forEach(function (k) {
      if (keys && keys.indexOf(k) < 0) return;
      var w = cur.widgets[k];
      if (w && w.setValue) { try { w.setValue(tool.params[k]); } catch (e) { if (window.console) console.error(e); } }
    });
  }

  function syncVisibility(tool) {
    if (!cur) return;
    Object.keys(cur.rows).forEach(function (k) {
      var show = S.paramVisible(cur.specs[k], tool.params);
      cur.rows[k].style.display = show ? '' : 'none';
    });
    D.$$('.ctl-more', root).forEach(function (m) {
      var any = D.$$('.ctl-more-body > [data-key], .ctl-more-body .wheel-cell', m).some(function (r) { return r.style.display !== 'none'; });
      m.style.display = any ? '' : 'none';
    });
  }

  function onLook(e) {
    if (!e || !root) return;
    var tool = S.selectedTool();
    if (!cur) { render(); return; }
    if (!tool || tool.id !== cur.toolId || tool.type !== cur.type) { render(); return; }
    switch (e.kind) {
      case 'params':
        if (e.toolId !== tool.id) return;
        syncAccessories(tool);
        if (e.source === 'controls' && e.key) { syncVisibility(tool); return; }
        syncValues(tool, e.key ? [e.key] : (e.keys || null));
        syncVisibility(tool);
        return;
      case 'toggle':
        if (e.toolId === tool.id) updateHeader(tool);
        return;
      case 'structure':
        updateHeader(tool);
        return;
      case 'replace':
        syncValues(tool, null);
        syncVisibility(tool);
        updateHeader(tool);
        syncAccessories(tool);
        return;
      default:
        return;
    }
  }

  function feedHistogram() {
    if (!cur || !cur.curves.length || !UI.scopes || typeof UI.scopes.histogram !== 'function') return;
    var d = UI.renderer && UI.renderer.lastFrame;
    var data, w, hh;
    if (d && d.imageData) { data = d.imageData.data; w = d.width; hh = d.height; }
    else if (UI.renderer && UI.renderer.preview) { data = UI.renderer.preview.rgba; w = UI.renderer.preview.width; hh = UI.renderer.preview.height; }
    else return;
    var hist;
    try { hist = UI.scopes.histogram(data, w, hh); } catch (e) { return; }
    cur.curves.forEach(function (cw) { if (cw && cw.setHistogram) { try { cw.setHistogram(hist); } catch (e) { /* ignore */ } } });
  }

  function onFrame(f) {
    if (!cur || !cur.curves.length || !f || f.interactive || histTimer) return;
    histTimer = setTimeout(function () { histTimer = null; feedHistogram(); }, 140);
  }

  function onSelect() {
    var tool = S.selectedTool();
    // Undo/redo and look loads re-emit 'select' even when the same tool stays selected; its
    // widgets were already synced by the preceding 'look' event, so keep them (and the focus).
    if (cur && tool && tool.id === cur.toolId && tool.type === cur.type) return;
    render();
  }

  C.init = function (container) {
    root = container;
    S.on('select', onSelect);
    S.on('look', onLook);
    S.on('frame', onFrame);
    // Another pass became active: the empty state describes the pass the chain shows.
    S.on('pass', function () { if (!cur) render(); });
    // The I key (UI.state): the selected tool's primary pick target; again (or with any pick running) cancels.
    S.on('pickRequest', function (e) {
      if (UI.viewer && typeof UI.viewer.eyedropperActive === 'function' && UI.viewer.eyedropperActive()) { UI.viewer.cancelEyedropper(); return; }
      if (e && e.toolId) startPick(e.toolId, null);
    });
    render();
  };

  /** Re-lays out (wheel sizes) when the panel width calls for a different layout. Skipped while hidden. */
  C.relayout = D.debounce(function () {
    if (!cur || !root || !root.offsetWidth || !cur.wheelCounts.length) return;
    if (layoutSig() !== cur.layout) render();
  }, 150);
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/70-chain.js ---- */
/*
 * ChimeraFX Studio — the chain (UI.chain): the footer's stacked table of passes.
 *
 * ONE ROW PER PASS, top pass first like the pass panel (UI.passes, 72-passes.js), which is the
 * table's first column: each pass card sits beside its row. The other columns are the five
 * home stages (ChimeraFX.STAGES without Top), left -> right = the path of light; their names
 * head the columns once, chevrons between them. A cell is one stage of one pass: a well with
 * that pass's chips of that stage, a "+" (the tools the stage takes) and, while empty, a dashed
 * "+" hint ("+ drop a tool" in the active row). Chips: icon, name, one-line summary
 * (ChimeraFX.look.toolSummary), eye toggle and remove. Top, the look's one global group applied
 * after every pass at 100% (Strength doesn't fade it: a "100%" tag in its head), is ONE column
 * at the right end of the footer, outside the scrolling table, beside every row: its chips
 * stack top to bottom, then wrap into further columns (at most 34% of the footer; more scroll
 * inside it).
 *
 * The table scrolls both ways (.chain-scroll): the column heads stick to its top, the pass
 * column to its left. The active pass's card is raised with an ice edge and its row tinted; a
 * hidden pass dims its row's chips. A click on a row (not on a chip) makes its pass active; a
 * click on a chip selects it, which makes its pass active too.
 *
 * Drag & drop: chips are HTML5-draggable to reorder within a cell, move to another stage that
 * allows the tool (ChimeraFX.stageAllows; Top always does) or into another pass's row; with
 * Option (Alt on Windows) held at the drop a copy goes there instead (CH.isCopyDrag); library
 * tools can be dropped into any cell. While a tool is dragged, cells that don't take it are
 * dimmed. A saved look or a pass card being dragged (S.drag.kind 'look' / 'pass') dims nothing
 * and drops BETWEEN rows, anywhere on the table: UI.passes handles those drops and draws the
 * insertion line across the table. A saved look dropped on Top is stacked on top of the passes.
 *
 * Keyboard on a focused chip (and on a cell's "+" or hint): Enter/Space select · Left/Right the
 * previous / next chip or "+" of the row (past its end: Top) · Up/Down the same stage in the
 * row above / below (in Top: the previous / next Top chip) · Alt+Left/Right move the tool
 * (hopping to the next stage that allows it, Top included) · Alt+Up/Down move it to the pass
 * above / below (in Top: earlier / later) · Delete remove · E enable/disable. Only one row's
 * chips and "+" are in the Tab order: the row holding the keyboard, else the active pass's
 * (Top's are always). A chip, "+" or hint that takes the keyboard focus, and a selected chip,
 * is scrolled into view clear of the sticky heads (CH.revealChip); a pointer's focus scrolls
 * nothing, so a click lands on what it aimed at.
 *
 * Height: the footer's height is --chain-h on the root element. Automatic: every row, up to 30%
 * of the window below the toolbar in whole rows, then the table scrolls (CH.autoHeight). The
 * handle on the footer's top edge (a separator: drag, arrows, Home / End) sets a height of the
 * user's own, kept by 90-app through the state event 'chainHeight' { height } and given back
 * with CH.setHeight; double-click (or Enter) goes back to automatic. The chips in the table grow
 * with their rows (--chip-s on the table: up to 1.5×, as far as they still fit across; CH.chipScale).
 * The pass column's right edge is a handle too: its width (--passes-w on the footer) is kept
 * through the state event 'passesWidth' { width } and given back with CH.setPassesWidth.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var CH = UI.chain = {};
  var DRAG_MIME = 'application/x-chimerafx-tool';

  /**
   * Sizes in px, the same as the Chain CSS (tests/ui-passes.test.mjs checks both): the column
   * heads' row, a pass row, the gap between rows, the table's top and bottom padding, the room
   * under the table for a horizontal scrollbar and the footer's top border.
   */
  var SIZE = Object.freeze({ head: 22, row: 52, gap: 4, top: 6, bottom: 2, bar: 6, border: 1 });
  CH.SIZE = SIZE;
  /** A chip's height at scale 1 (styles.css .chip): a row less its cell's 3 px padding and 1 px border above and below. */
  var CHIP_H = 44;
  /** The most a chip in the table grows with a taller row (1.5: 66 px tall, in a row of 74 px or more). */
  var CHIP_SCALE_MAX = 1.5;
  /** The automatic height takes at most this share of the window below the toolbar (whole rows). */
  var AUTO_SHARE = 0.3;
  /** A height of the user's own leaves the viewer at least this tall. */
  var MIN_VIEWER = 220;

  var HOME = LS.STAGES.filter(function (st) { return !st.any; });
  var TOP = LS.STAGES.filter(function (st) { return st.any; })[0] || { id: 'top', label: 'Top', any: true, description: '' };
  /** Grid column of home stage i: 1 is the pass column, 2 a gap, then stages and chevrons alternate. */
  function colOf(i) { return 3 + 2 * i; }

  var root = null, scrollEl, tableEl, headBand, passesEl = null, handle, strengthWrap, strengthWidget = null, strengthCompact = false;
  var colHeads = Object.create(null); // stage id -> its column head
  var lanes = Object.create(null);   // pass id -> { id, bg, cells: { stage: cell }, sig, row, name }
  var laneOrder = '';                // the pass ids top first, as the rows are in the DOM
  var topCell = null;                // the Top column: { el, list, hint, add, count, indicator, stage }
  var topSig = null;
  var renderedPassId = null;         // the active pass when the rows were last synced
  var currentLane = null;            // the row whose chips and "+" are in the Tab order
  var lastLane = null;               // the row the keyboard was in last (Left from Top goes back to it)
  var summaryQueue = Object.create(null);
  var summaryRaf = null;
  var errorToolId = null;            // the tool that made the last render fail, until the next frame
  var userH = null;                  // the user's own height (px), null: automatic
  var appliedH = 0;                  // the height the footer has now
  var chipS = 1;                     // the table chips' scale now (--chip-s on the table)
  var fitKey = null;                 // what that scale was last fitted across the footer for (syncChipScale)
  var fitScale = 1;                  // the scale fitted then
  var passesW = null;                // the pass column's width the user dragged to (px), null: the usual one
  var pendingPassesW;                // a CH.setPassesWidth before init
  var passesHandle = null;
  var pendingH;                      // a CH.setHeight before init

  // ---------------------------------------------------------------------------
  // Chips
  // ---------------------------------------------------------------------------
  function summaryOf(tool) {
    try { return LS.look.toolSummary(tool) || ''; } catch (e) { return ''; }
  }

  function chip(tool) {
    var def = S.def(tool);
    var name = def ? def.name : tool.type;
    var off = tool.enabled === false;
    var eye = h('button', { type: 'button', class: 'chip-btn chip-eye', tabindex: '-1', title: off ? 'Enable (E)' : 'Disable (E)', 'aria-label': off ? 'Enable ' + name : 'Disable ' + name },
      D.icon(off ? 'eyeOff' : 'eye', 13));
    var x = h('button', { type: 'button', class: 'chip-btn chip-x', tabindex: '-1', title: 'Remove (Delete)', 'aria-label': 'Remove ' + name }, D.icon('close', 13));
    var el = h('div', {
      class: ['chip', tool.id === S.selectedId && 'is-selected', off && 'is-disabled', tool.id === errorToolId && 'is-error'],
      draggable: 'true', tabindex: '-1', role: 'button',
      'data-id': tool.id, 'aria-pressed': tool.id === S.selectedId ? 'true' : 'false',
      title: def && def.description ? name + ' — ' + def.description : name
    },
    h('span', { class: 'chip-icon' }, D.toolIcon(def && def.icon, 16)),
    h('span', { class: 'chip-text' },
      h('span', { class: 'chip-name' }, name),
      h('span', { class: 'chip-sum' }, summaryOf(tool) || ' ')),
    h('span', { class: 'chip-btns' }, eye, x));
    eye.addEventListener('click', function (e) { e.stopPropagation(); S.toggleTool(tool.id); });
    x.addEventListener('click', function (e) { e.stopPropagation(); S.removeTool(tool.id); });
    el.addEventListener('click', function () { S.select(tool.id); S.emit('showControls'); });
    el.addEventListener('keydown', onStopKey);
    el.addEventListener('dragstart', onChipDragStart);
    el.addEventListener('dragend', onDragEnd);
    return el;
  }

  function chipEl(id) { return id && root ? D.$('.chip[data-id="' + id + '"]', root) : null; }
  function focusChip(id) {
    var el = chipEl(id);
    if (el) el.focus();
  }

  // ---------------------------------------------------------------------------
  // Keyboard: the stops of a row (chips and "+", or an empty cell's hint) and of Top
  // ---------------------------------------------------------------------------
  function cellStops(cell) {
    if (cell.el.classList.contains('is-empty')) return [cell.hint];
    var chips = D.$$('.chip', cell.list);
    return cell.stage.any ? chips : chips.concat([cell.add]);
  }
  /** The keyboard stops of pass `passId`'s row, cell by cell (null: Top's chips, or its hint). */
  function stopsOf(passId) {
    if (!passId) return topCell ? cellStops(topCell) : [];
    var lane = lanes[passId];
    if (!lane) return [];
    var out = [];
    HOME.forEach(function (st) { out = out.concat(cellStops(lane.cells[st.id])); });
    return out;
  }
  /** The pass whose row holds `el` (null for Top or outside the rows). */
  function laneOf(el) {
    var cell = el && el.closest ? el.closest('.zone') : null;
    return cell ? cell.getAttribute('data-pass') || null : null;
  }
  function rowIds() { return passRows().map(function (p) { return p.id; }); }

  /** Where Left / Right / Up / Down go from stop `el` (null: nowhere). */
  function nextStop(el, key) {
    var passId = laneOf(el), stops = stopsOf(passId), i = stops.indexOf(el);
    if (i < 0) return null;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      var dir = key === 'ArrowRight' ? 1 : -1;
      if (stops[i + dir]) return stops[i + dir];
      if (passId && dir > 0) return stopsOf(null)[0] || null;           // past the row's end: Top
      if (!passId && dir < 0) {                                         // before Top: back to the row
        var back = stopsOf(lanes[lastLane] ? lastLane : (S.pass() ? S.pass().id : null));
        return back[back.length - 1] || null;
      }
      return null;
    }
    var down = key === 'ArrowDown';
    if (!passId) return stops[i + (down ? 1 : -1)] || null;              // Top: previous / next
    // The same stage of the row above / below, at the same place among its stops.
    var cell = el.closest('.zone'), stage = cell.getAttribute('data-stage');
    var at = cellStops(lanes[passId].cells[stage]).indexOf(el);
    var ids = rowIds(), r = ids.indexOf(passId) + (down ? 1 : -1);
    if (r < 0 || r >= ids.length || !lanes[ids[r]]) return null;
    var there = cellStops(lanes[ids[r]].cells[stage]);
    return there[Math.min(Math.max(at, 0), there.length - 1)] || null;
  }

  /** Keys on a chip, a cell's "+" or an empty cell's hint. */
  function onStopKey(e) {
    var el = e.currentTarget, k = e.key;
    var isChip = el.classList.contains('chip');
    var id = isChip ? el.getAttribute('data-id') : null;
    var tool = id ? S.getTool(id) : null;
    if (isChip && !tool) return;
    if (isChip && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      S.select(id);
      S.emit('showControls');
    } else if (isChip && (k === 'Delete' || k === 'Backspace')) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      var stops = stopsOf(laneOf(el)), i = stops.indexOf(el);
      var next = stops[i + 1] && stops[i + 1].classList.contains('chip') ? stops[i + 1] : (stops[i - 1] || null);
      var nextId = next && next.classList.contains('chip') ? next.getAttribute('data-id') : null;
      var cellEl = el.closest('.zone');
      S.removeTool(id);
      if (nextId) focusChip(nextId);
      else if (cellEl) {
        var c = cellOf(cellEl), s = c ? cellStops(c) : [];
        if (s[0]) s[0].focus();
      }
    } else if (isChip && (k === 'e' || k === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      S.toggleTool(id);
      focusChip(id);
    } else if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      if (e.altKey) { if (tool) moveByKeyboard(tool, k); return; }
      var to = nextStop(el, k);
      if (to) focusStop(to, laneOf(el));
    }
  }

  /**
   * Moves the keyboard to stop `to` (coming from row `fromLane`, null for Top): its row takes the
   * Tab order and it is scrolled into view. (focusin does the same, but not every engine sends it
   * while the window itself has no focus.)
   */
  function focusStop(to, fromLane) {
    if (fromLane) lastLane = fromLane;
    to.focus();
    var lane = laneOf(to);
    if (lane) { lastLane = lane; if (lane !== currentLane) syncTabs(lane); }
    revealChip(to);
  }

  /** The cell record of a cell element. */
  function cellOf(cellEl) {
    if (!cellEl) return null;
    if (topCell && cellEl === topCell.el) return topCell;
    var lane = lanes[cellEl.getAttribute('data-pass')];
    return lane ? lane.cells[cellEl.getAttribute('data-stage')] || null : null;
  }

  /**
   * Alt+Arrow on a chip. Left / Right: move within the stage, or hop to the nearest neighbouring
   * stage that allows the tool (Top included). Up / Down: to the same stage of the pass above /
   * below (a selected tool stays selected: its new pass becomes active); in Top, earlier / later.
   */
  function moveByKeyboard(tool, key) {
    var def = S.def(tool);
    if (!def) return;
    var vertical = key === 'ArrowUp' || key === 'ArrowDown';
    var dir = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
    if (vertical && tool.stage !== 'top') {
      var ps = LS.look.passesOf(S.look), from = S.passOfTool(tool.id);
      var to = ps[ps.indexOf(from) + (key === 'ArrowUp' ? 1 : -1)]; // look.passes runs bottom -> top
      if (to && S.moveTool(tool.id, tool.stage, S.indexInStage(tool), to.id) && S.selectedId === tool.id) S.select(tool.id);
      focusChip(tool.id);
      return;
    }
    var same = S.stageTools(tool.stage, tool.stage === 'top' ? null : (S.passOfTool(tool.id) || {}).id);
    var i = same.indexOf(tool);
    if ((dir < 0 && i > 0) || (dir > 0 && i < same.length - 1)) {
      S.moveTool(tool.id, tool.stage, i + dir);
    } else if (!vertical) {
      var si = LS.STAGE_INDEX[tool.stage] + dir;
      while (si >= 0 && si < LS.STAGES.length) {
        var sid = LS.STAGES[si].id;
        if (LS.stageAllows(def, sid)) {
          S.moveTool(tool.id, sid, dir > 0 ? 0 : undefined);
          break;
        }
        si += dir;
      }
    }
    focusChip(tool.id);
  }

  /** Tab order: the stops of one row (the row holding the keyboard, else the active pass's) and Top's. */
  function syncTabs(passId) {
    if (!root) return;
    var a = document.activeElement;
    var focused = a && root.contains(a) ? laneOf(a) : null;
    currentLane = passId && lanes[passId] ? passId : (focused || (S.pass() ? S.pass().id : null));
    Object.keys(lanes).forEach(function (id) {
      var on = id === currentLane, lane = lanes[id];
      HOME.forEach(function (st) {
        var c = lane.cells[st.id];
        D.$$('.chip', c.list).forEach(function (el) { el.tabIndex = on ? 0 : -1; });
        c.add.tabIndex = on ? 0 : -1;
        c.hint.tabIndex = on ? 0 : -1;
      });
    });
    if (topCell) D.$$('.chip', topCell.list).forEach(function (el) { el.tabIndex = 0; });
  }

  // ---------------------------------------------------------------------------
  // Drag & drop
  // ---------------------------------------------------------------------------
  function onChipDragStart(e) {
    var id = e.currentTarget.getAttribute('data-id');
    var tool = S.getTool(id), def = tool && S.def(tool);
    if (!tool || !def) { e.preventDefault(); return; }
    try {
      e.dataTransfer.effectAllowed = 'copyMove'; // Option/Alt at the drop duplicates (CH.isCopyDrag)
      e.dataTransfer.setData('text/plain', 'chimerafx-tool:' + id);
      e.dataTransfer.setData(DRAG_MIME, id);
    } catch (err) { /* some engines restrict custom types */ }
    var el = e.currentTarget;
    setTimeout(function () { el.classList.add('is-drag-source'); }, 0);
    S.setDrag({ kind: 'move', id: id, type: tool.type, stages: LS.allowedStages(def), name: def.name });
  }

  function onDragEnd(e) {
    if (e && e.currentTarget && e.currentTarget.classList) e.currentTarget.classList.remove('is-drag-source');
    if (root) D.$$('.is-drag-source', root).forEach(function (el) { el.classList.remove('is-drag-source'); });
    S.setDrag(null);
  }
  CH.endDrag = onDragEnd;

  /** True if a cell of `stage` takes the tool being dragged. Saved looks and passes (kinds 'look', 'pass') don't drop on cells. */
  function allowed(stage) {
    var d = S.drag;
    if (!isToolDrag(d)) return false;
    var def = d.type ? LS.getTool(d.type) : null;
    if (def) return LS.stageAllows(def, stage);
    return !!d.stages && d.stages.indexOf(stage) >= 0;
  }
  function isLookDrag(d) { return !!d && d.kind === 'look'; }
  /** A tool from the library (kind 'new') or a chip (kind 'move'): the only drags cells light up for. */
  function isToolDrag(d) { return !!d && d.kind !== 'look' && d.kind !== 'pass'; }

  /**
   * True when a chip drag duplicates instead of moving: Option (Alt on Windows) is held, as
   * Option/Alt-drag duplicates a layer or an effect in Photoshop. Read on every dragover and at
   * the drop (the key can change mid-drag) and kept on S.drag.copy, so the drop slot counts the
   * original, which stays; the strip gets is-copy-drag (the original stays undimmed).
   */
  CH.isCopyDrag = function (e) {
    var d = S.drag, move = !!d && d.kind === 'move';
    var copy = move && !!(e && e.altKey);
    if (move) d.copy = copy;
    if (root) root.classList.toggle('is-copy-drag', copy);
    return copy;
  };

  function dragChips(z) {
    var d = S.drag;
    // A moved chip leaves its place, so it doesn't count; a duplicated one (Option/Alt) stays.
    return D.$$('.chip', z.list).filter(function (c) { return !(d && d.kind === 'move' && !d.copy && c.getAttribute('data-id') === d.id); });
  }

  /** A row's cell: the insertion index among its chips (excluding the one being dragged) + the indicator's x. */
  function dropSlot(z, clientX) {
    var chips = dragChips(z);
    var box = z.el.getBoundingClientRect();
    var idx = chips.length, x;
    for (var i = 0; i < chips.length; i++) {
      var r = chips[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) { idx = i; break; }
    }
    if (!chips.length) x = z.list.getBoundingClientRect().left - box.left + 2;
    else if (idx < chips.length) x = chips[idx].getBoundingClientRect().left - box.left - 4;
    else x = chips[chips.length - 1].getBoundingClientRect().right - box.left + 3;
    return { index: idx, x: x, y: null };
  }

  /**
   * Top: its chips run down a column, then on in the next one. The insertion index (column by
   * column) + the indicator: a line above the chip the tool goes before, or below the one it
   * follows in its column.
   */
  function dropSlotTop(z, clientX, clientY) {
    var chips = dragChips(z);
    var box = z.el.getBoundingClientRect();
    var idx = chips.length, below = false;
    for (var i = 0; i < chips.length; i++) {
      var r = chips[i].getBoundingClientRect();
      if (clientX < r.left) { idx = i; below = i > 0; break; }             // a column further right
      if (clientX < r.right && clientY < r.top + r.height / 2) { idx = i; break; }
    }
    var ref, y, x, w;
    if (!chips.length) {
      ref = z.list.getBoundingClientRect();
      return { index: 0, x: ref.left - box.left + 4, y: ref.top - box.top + 3, w: Math.max(0, ref.width - 8) };
    }
    if (idx < chips.length && !below) { ref = chips[idx].getBoundingClientRect(); y = ref.top - box.top - 3; }
    else { ref = chips[idx - 1].getBoundingClientRect(); y = ref.bottom - box.top + 1; }
    x = ref.left - box.left;
    w = ref.width;
    return { index: idx, x: x, y: y, w: w };
  }

  function allCells() {
    var out = topCell ? [topCell] : [];
    Object.keys(lanes).forEach(function (id) { HOME.forEach(function (st) { out.push(lanes[id].cells[st.id]); }); });
    return out;
  }

  function clearIndicators() {
    allCells().forEach(function (c) {
      c.el.classList.remove('is-drop-target');
      c.indicator.style.display = 'none';
    });
  }

  function bindCellDnD(z) {
    var sid = z.stage.id;
    z.el.addEventListener('dragenter', function (e) {
      if (S.drag && allowed(sid)) e.preventDefault();
    });
    z.el.addEventListener('dragover', function (e) {
      // Saved looks and passes aren't tools: the table (UI.passes) or Top's own handler takes them.
      if (!isToolDrag(S.drag)) return;
      if (!allowed(sid)) {
        try { e.dataTransfer.dropEffect = 'none'; } catch (err) { /* ignore */ }
        return;
      }
      e.preventDefault();
      var copy = CH.isCopyDrag(e);
      try { e.dataTransfer.dropEffect = S.drag.kind === 'move' && !copy ? 'move' : 'copy'; } catch (err) { /* ignore */ }
      var slot = z.stage.any ? dropSlotTop(z, e.clientX, e.clientY) : dropSlot(z, e.clientX);
      if (!z.el.classList.contains('is-drop-target')) { clearIndicators(); z.el.classList.add('is-drop-target'); }
      z.indicator.style.display = 'block';
      if (slot.y === null) z.indicator.style.transform = 'translateX(' + Math.round(slot.x) + 'px)';
      else {
        z.indicator.style.width = Math.round(slot.w) + 'px';
        z.indicator.style.transform = 'translate(' + Math.round(slot.x) + 'px, ' + Math.round(slot.y) + 'px)';
      }
    });
    z.el.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && z.el.contains(e.relatedTarget)) return;
      z.el.classList.remove('is-drop-target');
      z.indicator.style.display = 'none';
    });
    z.el.addEventListener('drop', function (e) {
      var d = S.drag;
      if (!d || !allowed(sid)) return;
      e.preventDefault();
      e.stopPropagation();
      var copy = CH.isCopyDrag(e); // before the slot: a copy's slot counts the original
      var slot = z.stage.any ? dropSlotTop(z, e.clientX, e.clientY) : dropSlot(z, e.clientX);
      var passId = z.passId; // null: Top
      clearIndicators();
      S.setDrag(null);
      if (d.kind === 'move' && copy) {
        var dup = S.duplicateToolTo(d.id, sid, slot.index, passId);
        if (dup) focusChip(dup.id);
      } else if (d.kind === 'move') {
        S.moveTool(d.id, sid, slot.index, passId);
        S.select(d.id);
        focusChip(d.id);
      } else if (d.kind === 'new') {
        S.addTool(d.type, sid, slot.index, d.params, passId); // params: e.g. a library LUT's { lut: ref }
        S.emit('showControls');
      }
    });
  }

  function onDragState(d) {
    if (!root) return;
    // Only tool drags light up / dim the cells; a saved look or a pass (kinds 'look', 'pass') dims nothing.
    var tool = isToolDrag(d);
    root.classList.toggle('is-dragging', tool);
    root.classList.toggle('is-look-drag', isLookDrag(d));
    allCells().forEach(function (z) {
      var ok = tool && allowed(z.stage.id);
      z.el.classList.toggle('drop-allowed', ok);
      z.el.classList.toggle('drop-disallowed', tool && !ok);
    });
    if (!d) { clearIndicators(); setTopTarget(false); root.classList.remove('is-copy-drag'); }
  }

  // A saved look (from My Looks) dropped on Top is stacked on top of the passes
  // (UI.passes.dropLook); the pass column previews where it lands. Between the rows, the table
  // itself takes it (UI.passes binds the table: see CH.init).
  function isLookOver(e) { return isLookDrag(S.drag) || (!S.drag && !!UI.passes && UI.passes.isLookDrag(e)); }
  function setTopTarget(on) {
    if (!topCell || topCell.el.classList.contains('is-look-target') === on) return;
    topCell.el.classList.toggle('is-look-target', on);
    if (UI.passes && UI.passes.previewDrop) UI.passes.previewDrop(on);
  }
  function bindTopLookDrop() {
    var el = topCell.el;
    function over(e) {
      if (!isLookOver(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = UI.passes && UI.passes.lookDropEffect ? UI.passes.lookDropEffect(e) : 'copy'; } catch (err) { /* ignore */ }
      setTopTarget(true);
    }
    el.addEventListener('dragenter', over);
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      setTopTarget(false);
    });
    el.addEventListener('drop', function (e) {
      if (!isLookOver(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setTopTarget(false);
      if (UI.passes && UI.passes.dropLook) UI.passes.dropLook(e, null);
      else S.setDrag(null);
    });
  }

  // ---------------------------------------------------------------------------
  // "+" menus
  // ---------------------------------------------------------------------------
  /** The tools stage `sid` takes, by group; a pick adds it to pass `passId` (null: Top). */
  function openAddMenu(sid, anchor, passId) {
    var tools = LS.toolsForStage(sid);
    var groups = [], byGroup = Object.create(null);
    tools.forEach(function (def) {
      var g = def.group || 'Other';
      if (!byGroup[g]) { byGroup[g] = []; groups.push(g); }
      byGroup[g].push(def);
    });
    var items = [];
    groups.forEach(function (g, gi) {
      if (gi) items.push({ separator: true });
      items.push({ header: g });
      byGroup[g].forEach(function (def) {
        items.push({
          label: def.name, icon: D.toolIconKey(def.icon), title: def.description || '',
          onSelect: function () { S.addTool(def.type, sid, undefined, undefined, passId || null); S.emit('showControls'); }
        });
      });
    });
    if (!items.length) items.push({ label: 'No tools available for this stage', disabled: true });
    D.menu(anchor, items, { className: 'menu-tools' });
  }

  // ---------------------------------------------------------------------------
  // Cells
  // ---------------------------------------------------------------------------
  /** A cell: stage `st` of pass `passId` (a well in the table), or, without a pass, the Top column. */
  function makeCell(st, passId) {
    var any = !!st.any;
    var add = h('button', { type: 'button', class: 'zone-add', tabindex: '-1' }, D.icon('plus', 13));
    var hint = h('button', { type: 'button', class: 'zone-hint', tabindex: '-1' },
      h('span', { class: 'zone-hint-plus', 'aria-hidden': 'true' }, '+'),
      h('span', { class: 'zone-hint-text', 'aria-hidden': 'true' }, any ? ' drop any tool' : ' drop a tool'));
    var list = h('div', { class: 'zone-list' });
    var indicator = h('div', { class: 'drop-indicator' });
    var el = h('div', { class: 'zone is-empty' + (any ? ' zone-any' : ''), 'data-stage': st.id, role: 'group' });
    var cell = { el: el, list: list, hint: hint, add: add, indicator: indicator, stage: st, passId: passId || null, count: null };
    if (any) {
      // Top runs after the strength blend: a tag in its head says it stays at 100% (the
      // explanation is also there for screen readers, not only in the tooltip).
      var tag = h('span', { class: 'zone-tag', title: 'Applied after Strength, at full strength' },
        '100%', h('span', { class: 'chain-vh' }, ', applied at full strength, after Strength'));
      cell.count = h('span', { class: 'zone-count' });
      add.tabIndex = 0;
      add.title = 'Add a tool to ' + st.label;
      add.setAttribute('aria-label', 'Add a tool to ' + st.label);
      hint.title = st.label + ' — drop any tool here';
      hint.setAttribute('aria-label', 'Add a tool to ' + st.label);
      hint.tabIndex = 0;
      el.setAttribute('aria-label', st.label + ': applied after every pass, at full strength');
      el.title = st.description || '';
      el.appendChild(h('div', { class: 'zone-head' },
        h('span', { class: 'zone-icon' }, D.icon(st.id, 14)),
        h('span', { class: 'zone-label' }, st.label), tag, cell.count, add));
      list.appendChild(hint);
    } else {
      list.appendChild(add);
      list.appendChild(hint);
      el.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.chip, button')) return;
        S.selectPass(passId);
      });
    }
    el.appendChild(list);
    el.appendChild(indicator);
    add.addEventListener('click', function (e) { e.stopPropagation(); openAddMenu(st.id, add, passId); });
    hint.addEventListener('click', function (e) { e.stopPropagation(); openAddMenu(st.id, any ? add : hint, passId); });
    if (!any) {
      add.addEventListener('keydown', onStopKey);
      hint.addEventListener('keydown', onStopKey);
    } else hint.addEventListener('keydown', onStopKey);
    bindCellDnD(cell);
    return cell;
  }

  /** A row's cells say which pass and stage they are (screen readers, tooltips). */
  function labelCell(c, name) {
    var st = c.stage;
    c.el.setAttribute('aria-label', st.label + ' · ' + name);
    c.el.title = st.label + ' · ' + name;
    c.add.title = 'Add a tool to ' + st.label;
    c.add.setAttribute('aria-label', 'Add a tool to ' + st.label + ' in ' + name);
    c.hint.title = st.label + ' — drop a tool here';
    c.hint.setAttribute('aria-label', 'Add a tool to ' + st.label + ' in ' + name);
  }

  /** Puts `items` (tools of the cell's stage) into cell `c` as chips. */
  function fillCell(c, items) {
    D.$$('.chip', c.list).forEach(D.remove);
    var before = c.stage.any ? c.hint : c.add;
    items.forEach(function (t) { c.list.insertBefore(chip(t), before); });
    c.el.classList.toggle('is-empty', !items.length);
    if (c.count) c.count.textContent = items.length ? String(items.length) : '';
  }

  /** The summaries of a cell's chips, for rows that keep their chips (an undo can change params). */
  function refreshSummaries(c) {
    D.$$('.chip', c.list).forEach(function (el) {
      var tool = S.getTool(el.getAttribute('data-id')), sum = el.querySelector('.chip-sum');
      var text = tool ? summaryOf(tool) || ' ' : ' ';
      if (sum && sum.textContent !== text) sum.textContent = text;
    });
  }

  function makeLane(pass) {
    var id = pass.id;
    var lane = { id: id, bg: h('div', { class: 'lane', 'data-pass': id, 'aria-hidden': 'true' }), cells: Object.create(null), sig: null, row: -1, name: null };
    lane.bg.addEventListener('click', function () { S.selectPass(id); });
    HOME.forEach(function (st, i) {
      var c = makeCell(st, id);
      c.el.setAttribute('data-pass', id);
      c.el.style.gridColumn = String(colOf(i));
      lane.cells[st.id] = c;
    });
    lanes[id] = lane;
    return lane;
  }
  function laneEls(lane) { return [lane.bg].concat(HOME.map(function (st) { return lane.cells[st.id].el; })); }
  function dropLane(id) {
    laneEls(lanes[id]).forEach(D.remove);
    delete lanes[id];
  }

  function toolSig(tools) {
    return tools.map(function (t) { return t.id + ':' + t.type + ':' + t.stage + (t.enabled === false ? ':0' : ':1'); }).join('|');
  }

  /** The look's passes as the rows show them: top pass first. */
  function passRows() { return S.look ? LS.look.passesOf(S.look).slice().reverse() : []; }

  /** The active row is tinted and shows its hints in full; a hidden pass dims its chips. */
  function syncLane(lane, p, activeId) {
    var on = p.id === activeId, hidden = p.enabled === false, name = p.name || 'Pass';
    lane.bg.classList.toggle('is-on', on);
    lane.bg.classList.toggle('is-muted', hidden);
    HOME.forEach(function (st) {
      var c = lane.cells[st.id];
      c.el.classList.toggle('is-active', on);
      c.el.classList.toggle('is-muted', hidden);
      if (lane.name !== name) labelCell(c, name);
    });
    lane.name = name;
  }
  function syncLanes() {
    var active = S.pass(), activeId = active ? active.id : null;
    passRows().forEach(function (p) { if (lanes[p.id]) syncLane(lanes[p.id], p, activeId); });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  /**
   * Scrolls the table so `el` is fully visible, 8 px clear of the sticky pass column on the left
   * and 4 px under the sticky column heads (axis 'x', 'y', or both).
   */
  function revealIn(el, axis) {
    if (!scrollEl || !el || !scrollEl.contains(el)) return;
    var box = scrollEl.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.width && !r.height) return; // not laid out (hidden): nothing to show
    if (axis !== 'y') {
      var left = (passesEl ? Math.max(box.left, passesEl.getBoundingClientRect().right) : box.left) + 8;
      var right = box.right - 8, dx = 0;
      if (r.right > right) dx = r.right - right;
      if (r.left - dx < left) dx = r.left - left; // never past the left edge
      if (dx) scrollEl.scrollLeft += dx > 0 ? Math.ceil(dx) : Math.floor(dx);
    }
    if (axis !== 'x') {
      var top = (headBand ? Math.max(box.top, headBand.getBoundingClientRect().bottom) : box.top) + 4;
      var bottom = box.bottom - SIZE.bar - 2, dy = 0;
      if (r.bottom > bottom) dy = r.bottom - bottom;
      if (r.top - dy < top) dy = r.top - top;
      if (dy) scrollEl.scrollTop += dy > 0 ? Math.ceil(dy) : Math.floor(dy);
    }
  }
  /** Top's chips scroll inside its own list (its head is always in view). */
  function revealInTop(el) {
    var list = topCell.list;
    var br = list.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    var left = br.left + 4, right = br.right - 4, d = 0;
    if (r.right > right) d = r.right - right;
    if (r.left - d < left) d = r.left - left;
    if (d) list.scrollLeft += d > 0 ? Math.ceil(d) : Math.floor(d);
  }
  /** Scrolls chip (or "+", hint) `el` and its focus ring fully into view: in the table, or in Top's list. */
  function revealChip(el) {
    if (!el || !root || !root.contains(el)) return;
    if (topCell && topCell.el.contains(el)) {
      if (topCell.list.contains(el)) revealInTop(el);
      return;
    }
    revealIn(el, 'both');
  }
  CH.revealChip = revealChip;
  /** Scrolls the table vertically so `el` (a pass card, a row) is in view under the column heads. */
  CH.revealRow = function (el) { revealIn(el, 'y'); };
  function revealSelected() {
    var sel = chipEl(S.selectedId);
    if (sel) revealChip(sel);
  }
  function revealActive() {
    var p = S.pass(), lane = p ? lanes[p.id] : null;
    if (lane) revealIn(lane.bg, 'y');
  }

  /**
   * Builds the rows (one per pass, top first) and Top. Rows are kept per pass: a row's chips are
   * rebuilt only when its tools changed. scroll: 'reset' (a loaded look: the table starts at its
   * top left), 'keep' (undo / redo: it stays); by default the active pass's row is scrolled into
   * view when the active pass changed. After a reset or keep, the selected chip is revealed.
   */
  function renderAll(scroll) {
    if (!tableEl || !S.look) return;
    var rows = passRows(), active = S.pass(), activeId = active ? active.id : null;
    var a = document.activeElement;
    var hadEl = a && root.contains(a) ? a : null;
    var hadChip = hadEl && hadEl.classList && hadEl.classList.contains('chip') ? hadEl.getAttribute('data-id') : null;
    tableEl.style.setProperty('--rows', String(Math.max(1, rows.length)));
    var keep = Object.create(null);
    rows.forEach(function (p) { keep[p.id] = true; });
    Object.keys(lanes).forEach(function (id) { if (!keep[id]) dropLane(id); });
    var order = rows.map(function (p) { return p.id; }).join(',');
    var reorder = order !== laneOrder;
    rows.forEach(function (p, r) {
      var lane = lanes[p.id] || makeLane(p);
      if (lane.row !== r) {
        lane.row = r;
        laneEls(lane).forEach(function (el) { el.style.gridRow = String(r + 2); });
      }
      // The rows stay in the DOM in their visual order (screen readers, Tab).
      if (reorder) laneEls(lane).forEach(function (el) { tableEl.appendChild(el); });
      var tools = LS.look.passTools(p), sig = toolSig(tools);
      if (sig !== lane.sig) {
        lane.sig = sig;
        HOME.forEach(function (st) { fillCell(lane.cells[st.id], tools.filter(function (t) { return t.stage === st.id; })); });
      } else HOME.forEach(function (st) { refreshSummaries(lane.cells[st.id]); });
      syncLane(lane, p, activeId);
    });
    laneOrder = order;
    // A stage no pass uses: on narrow windows its head is only its icon (the name in the tooltip).
    HOME.forEach(function (st) {
      var used = rows.some(function (p) { return !lanes[p.id].cells[st.id].el.classList.contains('is-empty'); });
      if (colHeads[st.id]) colHeads[st.id].classList.toggle('is-empty', !used);
    });
    var top = LS.look.topTools(S.look), tsig = toolSig(top);
    if (tsig !== topSig) { topSig = tsig; fillCell(topCell, top); syncTopGrid(); } else refreshSummaries(topCell);
    root.classList.toggle('is-empty-look', !LS.look.allTools(S.look).length);
    var prev = renderedPassId;
    renderedPassId = activeId;
    syncTabs(null);
    syncHeight();
    if (hadEl && document.activeElement !== hadEl) {
      if (hadChip) focusChip(hadChip);
      else if (root.contains(hadEl)) hadEl.focus();
    }
    if (scroll === 'reset') { scrollEl.scrollLeft = 0; scrollEl.scrollTop = 0; }
    if (scroll === 'reset' || (scroll !== 'keep' && renderedPassId !== prev)) revealActive();
    if (scroll === 'reset' || scroll === 'keep') revealSelected();
  }
  CH.render = renderAll;

  function updateSelection() {
    if (!root) return;
    D.$$('.chip', root).forEach(function (el) {
      var on = el.getAttribute('data-id') === S.selectedId;
      el.classList.toggle('is-selected', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    revealSelected();
  }

  function flushSummaries() {
    summaryRaf = null;
    Object.keys(summaryQueue).forEach(function (id) {
      var el = D.$('.chip[data-id="' + id + '"] .chip-sum', root);
      var tool = S.getTool(id);
      if (el && tool) el.textContent = summaryOf(tool) || ' ';
    });
    summaryQueue = Object.create(null);
  }

  function onLook(e) {
    if (!e) return;
    if (e.kind === 'params') {
      if (e.toolId) {
        summaryQueue[e.toolId] = true;
        if (summaryRaf === null) summaryRaf = D.raf(flushSummaries);
      }
      return;
    }
    // Pass settings (name, opacity, blend…) don't change the chips; a hidden pass dims its row.
    if (e.kind === 'pass') { syncLanes(); return; }
    if (e.kind === 'strength' || e.kind === 'replace') syncStrength(e);
    if (e.kind === 'meta' || e.kind === 'strength') return;
    // A loaded look starts at the top left; undo / redo keep the place.
    renderAll(e.kind === 'replace' ? (e.source === 'history' ? 'keep' : 'reset') : undefined);
  }

  // The active pass changed: its row lights up, takes the Tab order and is scrolled into view.
  function onPass() {
    var p = S.pass(), id = p ? p.id : null;
    syncLanes();
    syncTabs(null);
    if (id !== renderedPassId) { renderedPassId = id; revealActive(); }
  }

  // ---------------------------------------------------------------------------
  // Height: automatic, or the user's own (the handle on the footer's top edge)
  // ---------------------------------------------------------------------------
  function viewH() { var v = window.innerHeight; return v > 0 ? v : 900; }
  function toolbarH(vh) { return vh <= 760 ? 46 : 52; } // --toolbar-h (46 px on windows 760 px tall or less)
  var BASE = SIZE.border + SIZE.top + SIZE.head + SIZE.bottom + SIZE.bar, PITCH = SIZE.gap + SIZE.row;

  /** The footer height (px) that shows `rows` pass rows in full. */
  CH.heightFor = function (rows) { return BASE + Math.max(1, rows | 0) * PITCH; };
  /**
   * The automatic footer height for `n` passes in a window `vh` px tall: every row, up to
   * AUTO_SHARE of the window below the toolbar in whole rows (at least one); more rows scroll.
   */
  CH.autoHeight = function (n, vh) {
    vh = vh > 0 ? vh : 900;
    var fit = Math.max(1, Math.floor(((vh - toolbarH(vh)) * AUTO_SHARE - BASE) / PITCH));
    return CH.heightFor(Math.min(Math.max(1, n | 0), fit));
  };
  /** The heights the user's own is kept between: one row … the window minus the toolbar and MIN_VIEWER. */
  CH.heightRange = function (vh) {
    vh = vh > 0 ? vh : 900;
    var min = CH.heightFor(1);
    return { min: min, max: Math.max(min, vh - toolbarH(vh) - MIN_VIEWER) };
  };

  /**
   * Top's grid: as many 44 px rows as its well holds at the footer's height (its well is the
   * footer minus the border, Top's 6 px top padding, its head, a gap and 8 px under it, minus the
   * well's own border and padding), and the columns its chips need. Set explicitly (--top-rows,
   * --top-cols): engines size a grid that fills by column before they know its height, and would
   * keep room for a column per chip.
   */
  function syncTopGrid() {
    if (!topCell) return;
    var well = appliedH - (SIZE.border + SIZE.top + SIZE.head + SIZE.gap + SIZE.bottom + SIZE.bar) - 8;
    var rows = Math.max(1, Math.floor((well + SIZE.gap) / (44 + SIZE.gap)));
    var n = D.$$('.chip', topCell.list).length;
    topCell.el.style.setProperty('--top-rows', String(rows));
    topCell.el.style.setProperty('--top-cols', String(Math.max(1, Math.ceil(n / rows))));
  }

  // ---------------------------------------------------------------------------
  // Chips grow with their row
  // ---------------------------------------------------------------------------
  /**
   * The scale a footer `footerH` px tall holding `n` pass rows gives the chips in the table: a
   * chip fills its row less the cell's padding and border (44 px in a row of 52), 1 while the rows
   * are at their minimum (or scroll), at most CHIP_SCALE_MAX. Rounded down to 1/1000, so a chip
   * never makes its row taller than its share of the footer.
   */
  CH.chipScale = function (footerH, n) {
    n = Math.max(1, n | 0);
    var row = (Number(footerH) - BASE - n * SIZE.gap) / n;
    if (!(row > SIZE.row)) return 1;
    var s = Math.min(CHIP_SCALE_MAX, (row - (SIZE.row - CHIP_H)) / CHIP_H);
    return Math.max(1, Math.floor(s * 1000) / 1000);
  };
  /** The table chips' scale now (1: their usual 44 px). */
  CH.chipScaleNow = function () { return chipS; };

  function writeChipScale(s) {
    var st = tableEl && tableEl.style;
    if (!st || !st.setProperty) return;
    if (s === 1) { if (st.removeProperty) st.removeProperty('--chip-s'); else st.setProperty('--chip-s', '1'); }
    else st.setProperty('--chip-s', String(s));
  }
  /**
   * A hidden copy of the table (.is-probe: every column at its narrowest) for measuring:
   * width(s) → its width (px) at chip scale s, past which the table scrolls sideways; remove()
   * when done. The table on screen is never laid out at that width and back (its scroll position
   * and what is drawn stay put), and the copy skips laying out what can't change its width.
   */
  function tableProbe() {
    var probe = tableEl.cloneNode(true);
    probe.classList.add('is-probe');
    probe.setAttribute('aria-hidden', 'true');
    D.$$('[id]', probe).forEach(function (el) { el.removeAttribute('id'); });
    scrollEl.appendChild(probe);
    return {
      width: function (s) { probe.style.setProperty('--chip-s', String(s)); return probe.offsetWidth; },
      remove: function () { if (probe.parentNode) probe.parentNode.removeChild(probe); }
    };
  }
  /** What the fitted scale depends on besides the scale the rows want: a render that changes none (a param's new value) keeps it. */
  function fitKeyNow(want) {
    var parts = [want, appliedH, root.clientWidth, window.innerWidth <= 1279 ? 'narrow' : 'wide', passesWidthNow(), passesEl ? passesEl.className : '', topSig, laneOrder];
    Object.keys(lanes).forEach(function (id) { parts.push(id + '=' + lanes[id].sig); });
    return parts.join('|');
  }
  /**
   * Sets --chip-s on the table: the scale the rows' height gives (CH.chipScale), taken down to
   * what still fits across the footer without scrolling sideways (as much as fits between 1 and
   * that: the table's narrowest width grows in step with the chips); a table that scrolls
   * sideways at 1 keeps 1. The room is measured with Top at its own width (the table's column
   * flexes from 0 for the measure), so it doesn't depend on the chips' scale. Measured again only
   * when something it depends on changed (fitKeyNow).
   */
  function syncChipScale() {
    if (!root || !tableEl || !scrollEl) return;
    var n = S.look ? LS.look.passesOf(S.look).length : 1;
    var want = CH.chipScale(appliedH, n), s = 1;
    if (want > 1 && scrollEl.clientWidth > 0 && scrollEl.style) {
      var key = fitKeyNow(want);
      if (key === fitKey) s = fitScale;
      else {
        var left = scrollEl.scrollLeft, top = scrollEl.scrollTop;
        scrollEl.style.flexBasis = '0px';
        var room = scrollEl.clientWidth;
        scrollEl.style.flexBasis = '';
        var probe = tableProbe();
        var wide = probe.width(want);
        if (wide <= room) s = want;
        else {
          var base = probe.width(1);
          if (base < room && wide > base) s = Math.max(1, Math.floor((1 + (want - 1) * (room - base) / (wide - base)) * 1000) / 1000);
        }
        probe.remove();
        fitKey = key;
        fitScale = s;
        if (scrollEl.scrollLeft !== left) scrollEl.scrollLeft = left;
        if (scrollEl.scrollTop !== top) scrollEl.scrollTop = top;
      }
    }
    if (s !== chipS) writeChipScale(s);
    chipS = s;
  }

  function syncHeight() {
    if (!root) return;
    var vh = viewH(), n = S.look ? LS.look.passesOf(S.look).length : 1, px;
    var rg = CH.heightRange(vh);
    if (userH !== null) px = D.clamp(Math.round(userH), rg.min, rg.max);
    else px = CH.autoHeight(n, vh);
    var moved = px !== appliedH;
    if (moved) {
      appliedH = px;
      var de = document.documentElement;
      if (de && de.style && de.style.setProperty) de.style.setProperty('--chain-h', px + 'px');
      syncTopGrid();
    }
    syncChipScale(); // the chips follow the rows' height (and the chips there are now)
    if (moved) revealActive(); // a shorter footer (window, handle) keeps the active row in view
    if (handle) {
      var rows = Math.max(1, Math.floor((px - BASE) / PITCH));
      handle.setAttribute('aria-valuemin', String(rg.min));
      handle.setAttribute('aria-valuemax', String(rg.max));
      handle.setAttribute('aria-valuenow', String(px));
      handle.setAttribute('aria-valuetext', (userH === null ? 'Automatic: ' : '') + rows + (rows === 1 ? ' row' : ' rows') + ' of passes');
    }
  }

  /** Sets the user's own height (px; null: automatic). `save`: the user did it (90-app keeps it). */
  function setUserHeight(px, save) {
    var v = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(Number(px));
    var changed = v !== userH;
    userH = v;
    if (root) {
      root.classList.toggle('has-user-height', v !== null);
      syncHeight();
    }
    if (save && changed) S.emit('chainHeight', { height: userH });
  }
  /** Gives back a height the user set before (90-app, from the settings): px, or null for automatic. */
  CH.setHeight = function (px) {
    if (!root) { pendingH = px; return; }
    setUserHeight(px, false);
  };
  /** { height: the footer's height now (px), user: the user's own height or null (automatic) }. */
  CH.height = function () { return { height: appliedH, user: userH }; };

  function bindResize() {
    var drag = null;
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { y: e.clientY, h: appliedH, before: userH, moved: false };
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      root.classList.add('is-resizing');
    });
    handle.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = drag.y - e.clientY;
      if (!drag.moved && Math.abs(dy) < 2) return;
      drag.moved = true;
      var rg = CH.heightRange(viewH());
      setUserHeight(D.clamp(drag.h + dy, rg.min, rg.max), false);
    });
    function end() {
      if (!drag) return;
      var d = drag;
      drag = null;
      root.classList.remove('is-resizing');
      if (d.moved && userH !== d.before) S.emit('chainHeight', { height: userH });
    }
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
    handle.addEventListener('dblclick', function (e) { e.preventDefault(); setUserHeight(null, true); });
    handle.addEventListener('keydown', function (e) {
      var k = e.key, rg = CH.heightRange(viewH()), next;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (k === 'ArrowUp' || k === 'ArrowRight') next = appliedH + PITCH;
      else if (k === 'ArrowDown' || k === 'ArrowLeft') next = appliedH - PITCH;
      else if (k === 'Home') next = rg.min;
      else if (k === 'End') next = rg.max;
      else if (k === 'Enter') { e.preventDefault(); setUserHeight(null, true); return; }
      else return;
      e.preventDefault();
      setUserHeight(D.clamp(next, rg.min, rg.max), true);
    });
  }

  // ---------------------------------------------------------------------------
  // The pass column's width: the handle on its right edge
  // ---------------------------------------------------------------------------
  /**
   * The widths (px) the pass column can be dragged to, without the 44 px the "Baked" tag adds.
   * Its usual width is the stylesheet's: 280 px, 264 at 1279 px and below.
   */
  var PASSES_W = Object.freeze({ min: 224, max: 480 });
  CH.PASSES_W = PASSES_W;
  function passesWidthNow() {
    if (passesW !== null) return passesW;
    var vw = window.innerWidth;
    return vw > 0 && vw <= 1279 ? 264 : 280;
  }
  /** Sets the pass column's width (px; null: the usual one) as --passes-w on the footer. */
  function setPassesWidth(px) {
    passesW = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(D.clamp(Number(px), PASSES_W.min, PASSES_W.max));
    var st = root && root.style;
    if (st && st.setProperty) {
      if (passesW === null) { if (st.removeProperty) st.removeProperty('--passes-w'); }
      else st.setProperty('--passes-w', passesW + 'px');
    }
    if (passesHandle) passesHandle.sync();
    syncChipScale(); // the chips' room changed
  }
  /** Gives back a width the user set before (90-app, from the settings): px, or null for the usual one. */
  CH.setPassesWidth = function (px) {
    if (!root) { pendingPassesW = px; return; }
    setPassesWidth(px);
  };
  /** { width: the pass column's width now (px, without the "Baked" tag), user: the user's own or null }. */
  CH.passesWidth = function () { return { width: passesWidthNow(), user: passesW }; };

  function bindPassesResize() {
    var el = h('div', {
      class: 'passes-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the passes column',
      title: 'Drag to resize · double-click: the usual width'
    });
    passesEl.appendChild(el); // 72-passes re-renders its list only: the handle stays
    passesHandle = D.resizer(el, {
      axis: 'x', sign: 1, step: 16,
      get: passesWidthNow,
      range: function () { return { min: PASSES_W.min, max: PASSES_W.max }; },
      set: function (px, final) {
        setPassesWidth(px);
        if (final) S.emit('passesWidth', { width: passesW }); // 90-app keeps it
      },
      onStart: function () { root.classList.add('is-resizing-passes'); },
      onEnd: function () { root.classList.remove('is-resizing-passes'); }
    });
  }

  // ---------------------------------------------------------------------------
  // Strength (in the pass column's head; a column of its own without the pass panel)
  // ---------------------------------------------------------------------------
  function syncStrength(e) {
    if (!strengthWidget || (e && e.source === 'chain')) return;
    try { strengthWidget.setValue(S.look.strength); } catch (err) { /* ignore */ }
  }

  function buildStrength() {
    var W = UI.widgets;
    var onInput = function (v, info) { S.setStrength(v, { final: !!(info && info.final), source: 'chain' }); };
    if (W && W.slider) {
      try {
        strengthWidget = W.slider({
          label: 'Strength', min: 0, max: 1, step: 0.01, value: S.look.strength, defaultValue: 1, compact: strengthCompact,
          display: 'percent', hint: 'Fades every pass together, like layer opacity in Photoshop. Top stays at 100%.',
          onInput: onInput
        });
      } catch (e) { strengthWidget = null; if (window.console) console.error(e); }
    }
    if (!strengthWidget || !strengthWidget.el) {
      var range = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: S.look.strength });
      var out = h('span', { class: 'fb-out' }, Math.round(S.look.strength * 100) + '%');
      range.addEventListener('input', function () { out.textContent = Math.round(range.value * 100) + '%'; onInput(+range.value, { final: false }); });
      range.addEventListener('change', function () { onInput(+range.value, { final: true }); });
      strengthWidget = {
        el: h('label', { class: 'fb fb-number' }, h('span', { class: 'fb-label' }, 'Strength'), range, out),
        setValue: function (v) { range.value = v; out.textContent = Math.round(v * 100) + '%'; },
        destroy: function () {}
      };
    }
    D.empty(strengthWrap).appendChild(strengthWidget.el);
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  CH.init = function (container) {
    root = container;
    root.classList.add('chain');
    handle = h('div', {
      class: 'chain-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Height of the passes',
      title: 'Drag to resize the passes · double-click: automatic height'
    });
    scrollEl = h('div', { class: 'chain-scroll' });
    tableEl = h('div', { class: 'chain-table' });
    // The pass panel (72-passes.js) is the table's first column: its head holds Strength, its
    // cards line up with the rows. It takes the drops between rows on the whole table.
    passesEl = h('div', { class: 'chain-passes' });
    tableEl.appendChild(passesEl);
    headBand = h('div', { class: 'chain-headband', 'aria-hidden': 'true' });
    tableEl.appendChild(headBand);
    HOME.forEach(function (st, i) {
      if (i > 0) tableEl.appendChild(h('div', { class: 'zone-arrow', 'aria-hidden': 'true', style: { gridColumn: String(colOf(i) - 1) } }, D.icon('chevronRight', 12)));
      colHeads[st.id] = tableEl.appendChild(h('div', { class: 'col-head', 'data-stage': st.id, title: st.label + (st.description ? ' — ' + st.description : ''), style: { gridColumn: String(colOf(i)) } },
        h('span', { class: 'zone-icon' }, D.icon(st.id, 14)),
        h('span', { class: 'zone-label' }, st.label)));
    });
    scrollEl.appendChild(tableEl);
    root.appendChild(handle);
    root.appendChild(scrollEl);
    // Top is not the next step of the light path: a hairline, then its column beside every row.
    root.appendChild(h('div', { class: 'zone-sep', 'aria-hidden': 'true' }));
    topCell = makeCell(TOP, null);
    root.appendChild(topCell.el);
    var slot = null;
    if (UI.passes && typeof UI.passes.init === 'function') {
      try {
        slot = UI.passes.init(passesEl, { area: tableEl, scroller: scrollEl, reveal: CH.revealRow }) || null;
      } catch (e) { slot = null; if (window.console) console.error('[ChimeraFX] the pass panel failed to start:', e); }
    }
    if (!slot) { D.remove(passesEl); passesEl = null; }
    else bindPassesResize();
    if (pendingPassesW !== undefined) { var pw = pendingPassesW; pendingPassesW = undefined; setPassesWidth(pw); }
    // A chip, "+" or hint that takes the keyboard focus (Tab, arrows) is scrolled into view, and
    // its row takes the Tab order. Not on a pointer's focus: scrolling at pointerdown moves the
    // chip from under the pointer and the click misses it; the click selects the chip, and
    // selecting reveals it (updateSelection).
    var pointerFocus = false;
    root.addEventListener('pointerdown', function () {
      pointerFocus = true;
      setTimeout(function () { pointerFocus = false; }, 0);
    }, true);
    root.addEventListener('focusin', function (e) {
      var t = e.target;
      var c = t && t.closest ? t.closest('.chip, .zone-add, .zone-hint') : null;
      if (!c) return;
      var lane = laneOf(c);
      if (lane) { lastLane = lane; if (lane !== currentLane) syncTabs(lane); }
      if (!pointerFocus) revealChip(c);
    });
    // Shades under the sticky heads while the table is scrolled.
    var shade = D.rafThrottle(function () {
      root.classList.toggle('is-scrolled-x', scrollEl.scrollLeft > 0);
      root.classList.toggle('is-scrolled-y', scrollEl.scrollTop > 0);
    });
    scrollEl.addEventListener('scroll', shade);
    // Without the pass panel, Strength keeps a column of its own at the right.
    strengthCompact = !!slot;
    strengthWrap = slot || root.appendChild(h('div', { class: 'chain-strength' }));
    buildStrength();
    bindTopLookDrop();
    bindResize();
    // The chips' room changes with the footer's width (the window; in Photopea, its panels over
    // the Studio): fit their scale again. The footer's width doesn't depend on the chips.
    // The pass column's too: its "Baked" tag (72-passes) adds 44 px on a Strength, param or Apply
    // option change that doesn't render the table. --chip-s changes neither width (no loop).
    if (typeof window.ResizeObserver === 'function') {
      var footerW = -1, passesBoxW = -1;
      var ro = new window.ResizeObserver(function () {
        var w = root.clientWidth, pw = passesEl ? passesEl.offsetWidth : 0;
        if (w === footerW && pw === passesBoxW) return;
        footerW = w;
        passesBoxW = pw;
        syncChipScale();
      });
      ro.observe(root);
      if (passesEl) ro.observe(passesEl);
    }
    // The heads' type arriving late changes the table's narrowest width.
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(function () { fitKey = null; syncChipScale(); }, function () {});
    }
    if (pendingH !== undefined) { userH = pendingH === null || !isFinite(Number(pendingH)) ? null : Math.round(Number(pendingH)); pendingH = undefined; }
    renderAll('reset');
    S.on('look', onLook);
    S.on('pass', onPass);
    S.on('select', updateSelection);
    S.on('drag', onDragState);
    // Flag the chip whose tool made the preview render fail; clear it on the next good frame.
    S.on('renderError', function (e) {
      errorToolId = e && e.toolId ? e.toolId : null;
      D.$$('.chip.is-error', root).forEach(function (c) { c.classList.remove('is-error'); });
      var bad = chipEl(errorToolId);
      if (bad) bad.classList.add('is-error');
    });
    S.on('frame', function () {
      errorToolId = null;
      D.$$('.chip.is-error', root).forEach(function (c) { c.classList.remove('is-error'); });
    });
    // A drag that ends outside any drop zone (or is cancelled) never fires 'drop'.
    document.addEventListener('dragend', function () { if (S.drag) S.setDrag(null); }, true);
    document.addEventListener('drop', function () { if (S.drag) setTimeout(function () { S.setDrag(null); }, 0); }, true);
    window.addEventListener('resize', D.debounce(syncHeight, 60));
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/72-passes.js ---- */
/*
 * ChimeraFX Studio — the pass panel (UI.passes).
 *
 * The first column of the chain footer's table (70-chain.js): the look's passes as cards, TOP
 * PASS FIRST (the order of Photoshop's Layers panel; look.passes runs bottom -> top), each
 * beside its row of tools, and the global Strength in its head. The raised card is the active
 * pass (new tools go there; its row is tinted). A card is two lines, as tall as a row of
 * chips: eye (show / hide) · grip and name (drag to reorder, Option/Alt-drag to duplicate the
 * pass where it lands; double-click or F2 renames) ·
 * source (the original image or the passes below; not on the bottom pass, where both mean the
 * original) · "…" menu (Duplicate, Rename…, Move up, Move down, Delete); under them the
 * Opacity slider and the blend mode. A card is marked when its pass holds the tool that made
 * the preview fail. Clicking a card makes its pass active.
 *
 * A look of one pass at 100% Normal stays simple: one card whose second line is a dashed
 * "+ stack a pass" (a saved look dropped there goes on top). The mode is decided when the
 * passes change or the look is replaced, not while a pass's opacity is dragged (PS.simpleMode).
 * "+" adds an empty pass (above the active pass) or stacks a saved look from My Looks on top
 * (UI.presets.list / UI.presets.getLook, feature-detected). A saved look dragged from My Looks
 * (UI.state.drag.kind 'look') drops between the passes, over the cards or anywhere on their
 * rows of tools (the chain hands its table over as the drop area, PS.init's opts.area; the
 * insertion line spans it); Top takes it too (on top of the stack, see 70-chain.js). Every way
 * of stacking a saved look goes through PS.stackLook: all or nothing, one undo step, one toast.
 * The footer's height and scrolling are the chain's (the cards scroll with the rows).
 *
 * Keyboard on a focused row: Enter/Space make it active · Up/Down focus the row above /
 * below · Alt+Up/Down move the pass · F2 rename · E show / hide · Delete remove · Shift+F10
 * or the context-menu key open its menu; F2, E, Delete and Shift+F10 also from the row's eye,
 * source and "…" buttons, and the "…" menu gives the focus back to the row. The rename field
 * returns to the row on Enter / Escape; a click elsewhere commits and keeps that focus.
 * Alt+] / Alt+[ anywhere make the pass above / below active (UI.state's shortcuts).
 *
 * The mappings between rows, drop slots and look.passes indices, the menus and stacking a
 * saved look are plain functions of the state (PS.rowModel, PS.insertIndex, PS.moveIndex,
 * PS.addMenuItems, PS.passMenuItems, PS.stackSaved), so tests/ui-passes.test.mjs runs them
 * without a DOM. Nothing here touches the DOM before PS.init, except the toast of
 * PS.stackLook (UI.dom.toast).
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var PS = UI.passes = {};
  var LOOK_MIME = 'application/x-chimerafx-look';
  var PASS_MIME = 'application/x-chimerafx-pass';

  function isMac() { return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''); }
  function altKey() { return isMac() ? '⌥' : 'Alt+'; }
  function passesOf() { return S.look ? LS.look.passesOf(S.look) : []; }
  function full() { return passesOf().length >= LS.look.MAX_PASSES; }
  function blendLabel(b) { return (LS.look.BLEND_LABELS || {})[b] || b; }
  function toolsText(n) { return n + (n === 1 ? ' tool' : ' tools'); }

  // ---------------------------------------------------------------------------
  // Model (no DOM)
  // ---------------------------------------------------------------------------
  /**
   * What the rows show, TOP ROW FIRST: [{ id, name, index (in look.passes, bottom = 0), row
   * (0 = top row), active, enabled, opacity, blend, blendLabel, source, sourceShown (false on
   * the bottom pass), tools, top, bottom }].
   */
  PS.rowModel = function (look, activeId) {
    var ps = LS.look.passesOf(look), n = ps.length;
    return ps.map(function (p, i) {
      var blend = LS.look.passBlend(p);
      return {
        id: p.id, name: p.name || 'Pass', index: i, row: n - 1 - i, active: p.id === activeId,
        enabled: p.enabled !== false, opacity: LS.look.passOpacity(p), blend: blend, blendLabel: blendLabel(blend),
        source: LS.look.passSource(p), sourceShown: i > 0, tools: LS.look.passTools(p).length,
        top: i === n - 1, bottom: i === 0
      };
    }).reverse();
  };
  /** look.passes index of row `row` (0 = the top row) when there are `n` passes, and back. */
  PS.indexOfRow = function (row, n) { return n - 1 - row; };
  PS.rowOfIndex = function (index, n) { return n - 1 - index; };
  /**
   * Drop slots run top-down like the rows: slot 0 is above the top row, slot k between rows
   * k-1 and k, slot n below the bottom row. insertIndex(slot, n): the look.passes index a pass
   * dropped there gets (the index of S.addLookAsPass / S.addPass).
   */
  PS.insertIndex = function (slot, n) { return n - D.clamp(slot | 0, 0, n); };
  /**
   * moveIndex(from, slot, n): the final look.passes index (S.movePass) of the pass at index
   * `from` dropped in slot `slot`. Both slots next to its own row give `from` back (no move).
   */
  PS.moveIndex = function (from, slot, n) {
    var row = n - 1 - from, s = D.clamp(slot | 0, 0, n);
    return (n - 1) - (s > row ? s - 1 : s);
  };
  /** The slot right above the active pass's row: where "+" › "Empty pass" puts a new pass. */
  PS.slotAboveActive = function (look, activeId) {
    var ps = LS.look.passesOf(look), i = LS.look.passIndex(look, activeId);
    return ps.length - 1 - (i < 0 ? ps.length - 1 : i);
  };
  /** True for a look of one pass at 100% Normal: the panel then shows one compact row. */
  PS.isSimple = function (look) {
    var ps = LS.look.passesOf(look || S.look);
    return ps.length === 1 && LS.look.passOpacity(ps[0]) >= 1 && LS.look.passBlend(ps[0]) === 'normal';
  };
  function idsOf(look) { return LS.look.passesOf(look).map(function (p) { return p.id; }).join(','); }
  /**
   * The panel's mode for `look` (true: simple) when its rows were last built for `built`
   * ({ ids: the pass ids bottom -> top joined with ',', simple }; null before the first build).
   * It follows PS.isSimple, but while the passes stay the same it changes only on `recheck` (a
   * new look, undo / redo): dragging the only pass's opacity to 100% keeps its stacked row (and
   * the slider under the pointer) instead of rebuilding it as the simple one mid-gesture.
   */
  PS.simpleMode = function (look, built, recheck) {
    if (built && !recheck && built.ids === idsOf(look)) return !!built.simple;
    return PS.isSimple(look);
  };

  /** My Looks when it can list and hand out saved looks (U1's UI.presets.list / getLook), else null. */
  function presets() {
    var P = UI.presets;
    return P && typeof P.getLook === 'function' && typeof P.list === 'function' ? P : null;
  }
  /** The saved looks the "+" menu offers ([{ id, name, text, … }], newest first); [] without My Looks. */
  PS.savedLooks = function () {
    var P = presets();
    if (!P) return [];
    var list;
    try { list = P.list(); } catch (e) { list = null; }
    return Array.isArray(list) ? list.filter(function (e) { return e && e.id; }) : [];
  };

  /**
   * Stacks saved look `lookId` from My Looks as new passes, all or nothing: UI.presets.getLook
   * hands out a copy (by value), S.addLookAsPass inserts its passes at look.passes index
   * `index` (default: on top of the stack) as one undo step and makes the top new pass active.
   * Returns { passes, name } or { error, name? }: 'unavailable' (no My Looks), 'missing' (no
   * such look), 'empty' (nothing in it changes the image), 'full' (+ needed: the passes it
   * takes, more than the look has free under LS.look.MAX_PASSES; nothing was added).
   */
  PS.stackSaved = function (lookId, index) {
    var P = UI.presets;
    if (!P || typeof P.getLook !== 'function' || !S.look) return { error: 'unavailable' };
    var look = null;
    try { look = lookId ? P.getLook(lookId) : null; } catch (e) { look = null; }
    if (!look || typeof look !== 'object') return { error: 'missing' };
    var name = look.name || '';
    var needed = LS.look.passesFromLook(look).length;
    if (!needed) return { error: 'empty', name: name };
    if (passesOf().length + needed > LS.look.MAX_PASSES) return { error: 'full', name: name, needed: needed };
    var added = S.addLookAsPass(look, index === undefined ? null : index);
    return added && added.length ? { passes: added, name: name } : { error: 'full', name: name, needed: needed };
  };

  /** What a PS.stackSaved result tells the user (one toast on every path). */
  function stackText(res) {
    var q = '“' + (res.name || 'That look') + '”';
    if (res.error === 'full') {
      return q + ' needs ' + res.needed + ' free pass' + (res.needed === 1 ? '' : 'es') + ' — a look holds at most ' + LS.look.MAX_PASSES + '.';
    }
    if (res.error === 'empty') return q + ' has no tools to stack.';
    if (res.error === 'missing') return 'That saved look is no longer in My Looks.';
    if (res.error) return 'Saved looks can’t be stacked here yet.';
    var n = res.passes.length;
    // Several passes come in re-weighted (3–25% each, say), so together they give the look at
    // half its own strength: no single "50%" to show.
    return n === 1 ? 'Stacked ' + q + ' as a pass at ' + Math.round(LS.look.passOpacity(res.passes[0]) * 100) + '%'
      : 'Stacked ' + q + ' as ' + n + ' passes, at half its strength';
  }
  /**
   * Stacks saved look `lookId` (PS.stackSaved; index: default on top of the stack) and says what
   * happened in one toast, the same on every path: the "+" menu, a drop on the panel or the
   * strip, and My Looks' "Stack on current look". Returns PS.stackSaved's result.
   */
  PS.stackLook = function (lookId, index) {
    var res = PS.stackSaved(lookId, index);
    notify(stackText(res), res.error ? 'warn' : 'ok');
    if (!res.error) afterAdd();
    return res;
  };

  function byName(a, b) {
    var c = String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
    return c || (a < b ? -1 : (a > b ? 1 : 0));
  }
  /**
   * Saved looks (PS.savedLooks order: newest first) in My Looks' sections: [{ folder, looks }],
   * folders A-Z, then Unfiled (folder ''; the legacy 'My Looks' category counts as Unfiled).
   */
  function lookGroups(list) {
    var by = Object.create(null), unfiled = [];
    list.forEach(function (e) {
      var f = typeof e.category === 'string' ? e.category.trim() : '';
      if (f && f !== 'My Looks') (by[f] = by[f] || []).push(e); else unfiled.push(e);
    });
    var out = Object.keys(by).sort(byName).map(function (f) { return { folder: f, looks: by[f] }; });
    if (unfiled.length) out.push({ folder: '', looks: unfiled });
    return out;
  }

  /**
   * The "+" menu (UI.dom.menu items): "Empty pass" (S.addPass: 50%, reading the passes below
   * it, above the active pass), then the saved looks of My Looks, each one click away (it stacks
   * that look on top, PS.stackLook): under a "Saved look" header, or, once looks are filed in
   * folders, under one header per folder like My Looks' sections (A-Z, Unfiled last, newest
   * first inside each). Without saved looks: a disabled "No saved looks yet".
   */
  PS.addMenuItems = function () {
    var isFull = full();
    var items = [];
    if (isFull) items.push({ header: 'A look holds at most ' + LS.look.MAX_PASSES + ' passes' });
    items.push({
      label: 'Empty pass', icon: 'plus', disabled: isFull,
      title: 'A new pass at 50% above the active pass, working on the passes below it',
      onSelect: function () { if (S.addPass()) afterAdd(); }
    });
    items.push({ separator: true });
    var list = PS.savedLooks();
    if (!list.length) {
      items.push({ header: 'Saved look' });
      items.push({ label: 'No saved looks yet', disabled: true, title: 'Looks you save to My Looks can be stacked here as passes' });
      return items;
    }
    var groups = lookGroups(list), filed = groups.length > 1 || groups[0].folder !== '';
    groups.forEach(function (g) {
      items.push({ header: !filed ? 'Saved look' : (g.folder || 'Unfiled') });
      g.looks.forEach(function (e) {
        var name = e.name || 'Untitled Look';
        items.push({
          label: name, hint: e.text || '', disabled: isFull,
          title: 'Stack “' + name + '” on top, at half its strength',
          onSelect: function () { PS.stackLook(e.id); }
        });
      });
    });
    return items;
  };

  /** The "…" menu of pass `id` (UI.dom.menu items): Duplicate, Rename…, Move up, Move down, Delete. */
  PS.passMenuItems = function (id) {
    var ps = passesOf(), i = S.look ? LS.look.passIndex(S.look, id) : -1, n = ps.length;
    if (i < 0) return [];
    return [
      { label: 'Duplicate', icon: 'duplicate', disabled: n >= LS.look.MAX_PASSES, onSelect: function () { S.duplicatePass(id); } },
      { label: 'Rename…', icon: 'edit', hint: 'F2', onSelect: function () { startRename(id); } },
      { separator: true },
      { label: 'Move up', icon: 'chevronUp', hint: altKey() + '↑', disabled: i >= n - 1, onSelect: function () { move(id, 1); } },
      { label: 'Move down', icon: 'chevronDown', hint: altKey() + '↓', disabled: i <= 0, onSelect: function () { move(id, -1); } },
      { separator: true },
      {
        label: 'Delete', icon: 'trash', danger: true, disabled: n <= 1,
        title: n <= 1 ? 'A look keeps at least one pass' : '', onSelect: function () { S.removePass(id); }
      }
    ];
  };

  /** Moves pass `id` one place up (dir 1, towards the top) or down (-1). */
  function move(id, dir) {
    var i = LS.look.passIndex(S.look, id);
    if (i < 0) return false;
    var ok = S.movePass(id, i + dir);
    focusRow(id);
    return ok;
  }

  /**
   * True when Apply bakes the strength into the pixels although the host would make it the
   * layer opacity: in Photoshop (or Photopea) with "strength as opacity", a look with active
   * tools in Top below 100% strength (Top sits above the faded look; the plugin bakes it).
   * Never with Photoshop's "Passes as separate layers": the group's opacity is the strength
   * there, and Top gets a layer of its own above the group.
   */
  PS.strengthBaked = function () {
    var H = UI.host;
    if (!S.look || !H || (H.kind !== 'photoshop' && H.kind !== 'photopea')) return false;
    if (H.kind === 'photoshop' && H.passLayers && H.passLayers()) return false;
    if (H.settings && H.settings.strengthMode === 'bake') return false; // baked anyway
    return LS.util.clamp01(LS.util.finite(S.look.strength, 1)) < 1 && LS.look.hasActiveTop(S.look);
  };

  /** The id of the saved look a drop carries: S.drag first, then the drag data (another window). */
  function lookIdOf(e) {
    var d = S.drag;
    if (d && d.kind === 'look' && d.lookId) return String(d.lookId);
    var dt = e && e.dataTransfer;
    if (!dt) return null;
    var id = '';
    try { id = dt.getData(LOOK_MIME) || ''; } catch (err) { id = ''; }
    if (!id) {
      var t = '';
      try { t = dt.getData('text/plain') || ''; } catch (err) { t = ''; }
      if (t.indexOf('chimerafx-look:') === 0) id = t.slice('chimerafx-look:'.length);
    }
    return id || null;
  }
  /** True when a drag carries a saved look: S.drag, or the drag data types (dragover can't read the data). */
  PS.isLookDrag = function (e) {
    var d = S.drag;
    if (d) return d.kind === 'look';
    var types = e && e.dataTransfer && e.dataTransfer.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i++) if (types[i] === LOOK_MIME) return true;
    return false;
  };
  /**
   * The drop effect for a saved look: 'copy', unless the card's drag allows only 'move' or
   * 'link' (a drop effect outside its effectAllowed makes the browser refuse the drop).
   */
  PS.lookDropEffect = function (e) {
    var a = '';
    try { a = String((e && e.dataTransfer && e.dataTransfer.effectAllowed) || ''); } catch (err) { a = ''; }
    if (!a || a === 'all' || a === 'uninitialized' || /copy/i.test(a)) return 'copy';
    return /move/i.test(a) ? 'move' : (/link/i.test(a) ? 'link' : 'copy');
  };
  /**
   * Handles a drop of a saved look (from My Looks): stacks it at look.passes index `index`
   * (null: on top of the stack) with PS.stackLook's toast. Returns PS.stackSaved's result.
   */
  PS.dropLook = function (e, index) {
    var id = lookIdOf(e);
    if (S.drag) S.setDrag(null);
    hideSlot();
    if (!id) return { error: 'missing' };
    return PS.stackLook(id, index);
  };

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------
  var root = null, countEl, addBtn, listEl, dropEl, hintEl, strengthSlot, bakeEl, bakeDesc;
  var area = null, scroller = null, revealFn = null; // PS.init opts: the drop area, the scrolling box, its reveal
  var BAKE_TEXT = 'Apply bakes the strength into the pixels, because tools in Top sit above it: the new layer stays at 100% opacity.';
  var BAKE_DESC_ID = 'cfx-pass-bake-desc';
  var rows = Object.create(null);   // pass id -> { el, grab, nameEl, errEl, subEl, eye, src, more, slider, blend, editing }
  var built = null;                 // { ids, simple }: the passes (ids, order) and the mode the rows were built for
  var currentId = null;             // the row whose controls are in the Tab order
  var error = null;                 // { passId, toolName } of the last render error, until the next frame
  var dragId = null;                // the pass being dragged to reorder

  function notify(text, kind) { D.toast(text, { kind: kind || 'info' }); }

  function afterAdd() {
    var p = S.pass();
    if (p && rows[p.id]) scrollIntoView(rows[p.id].el);
  }

  function focusRow(id) {
    var r = id && rows[id];
    if (r && r.el && r.el.focus) { try { r.el.focus({ preventScroll: true }); } catch (e) { r.el.focus(); } scrollIntoView(r.el); }
  }

  /** Scrolls card `el` into view: through the chain's table (opts.reveal), else in the panel's own list. */
  function scrollIntoView(el) {
    if (!el) return;
    if (revealFn) { revealFn(el); return; }
    if (!listEl) return;
    var top = el.offsetTop, bottom = top + el.offsetHeight;
    if (top < listEl.scrollTop) listEl.scrollTop = Math.max(0, top - 2);
    else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight + 2;
  }

  /** Only the current row's controls (the focused row, else the active one) are in the Tab order. */
  function syncTabs(id) {
    if (id && rows[id]) currentId = id;
    else {
      var a = document.activeElement;
      var f = a && listEl.contains(a) && a.closest ? a.closest('.pass-row') : null;
      currentId = f ? f.getAttribute('data-id') : (S.pass() ? S.pass().id : null);
    }
    Object.keys(rows).forEach(function (rid) {
      var r = rows[rid], on = rid === currentId;
      r.el.tabIndex = on ? 0 : -1;
      D.$$('button, select, input, [role="slider"]', r.el).forEach(function (c) {
        if (c.classList.contains('pass-name-input')) return;
        c.tabIndex = on ? 0 : -1;
      });
    });
  }

  function sourceIcon(prev) {
    if (!prev) return D.icon('image', 14);
    // The passes below: two layers under an arrow pointing up into this pass.
    return h('svg', {
      class: 'ic', viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
    }, h('path', { d: 'M12 14V4.5M8 8.5l4-4 4 4' }), h('path', { d: 'M4.5 16.5l7.5 3.5 7.5-3.5' }), h('path', { d: 'M4.5 13l3 1.4M19.5 13l-3 1.4', opacity: '.55' }));
  }

  function destroyRows() {
    Object.keys(rows).forEach(function (id) {
      var r = rows[id];
      try { if (r.slider) r.slider.destroy(); } catch (e) { /* ignore */ }
      try { if (r.blend) r.blend.destroy(); } catch (e) { /* ignore */ }
    });
    rows = Object.create(null);
  }

  function buildRow(m, simple, multi) {
    var id = m.id;
    var eye = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-eye' });
    var nameEl = h('span', { class: 'pass-name' }, m.name);
    var errEl = h('span', { class: 'pass-err', hidden: true }, D.icon('warn', 12));
    var subEl = simple ? h('span', { class: 'pass-sub' }) : null;
    var grab = h('span', { class: 'pass-grab', draggable: multi ? 'true' : null },
      multi ? h('span', { class: 'pass-grip', 'aria-hidden': 'true' }, D.icon('drag', 12)) : null, nameEl, errEl, subEl);
    var more = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-more', title: 'More…', 'aria-haspopup': 'menu', 'aria-label': 'More actions for ' + m.name }, D.icon('more', 14));
    // Focusable from the start (syncTabs makes one row the Tab stop), so render can put the
    // keyboard back on a row right after rebuilding them. Two lines, as tall as a row of chips:
    // eye · name · source · "…", then Opacity and blend mode (simple: "+ stack a pass").
    var el = h('div', { class: ['pass-row', simple && 'is-simple'], role: 'listitem', tabindex: '-1', 'data-id': id }, eye, grab);
    var r = { id: id, el: el, grab: grab, nameEl: nameEl, errEl: errEl, subEl: subEl, eye: eye, more: more, src: null, slider: null, blend: null, editing: false };

    if (simple) {
      el.appendChild(more);
      el.appendChild(hintEl);
    } else {
      var W = UI.widgets;
      var opWrap = h('div', { class: 'pass-opacity', title: 'Opacity' });
      if (W && W.slider) {
        r.slider = W.slider({
          label: '', compact: true, display: 'percent', min: 0, max: 1, step: 0.01, value: m.opacity, defaultValue: 1,
          onInput: function (v, info) { S.setPass(id, { opacity: v }, { final: !!(info && info.final), source: 'passes' }); }
        });
        opWrap.appendChild(r.slider.el);
      }
      var blendWrap = h('div', { class: 'pass-blend', title: 'Blend mode' });
      if (W && W.choice) {
        r.blend = W.choice({
          label: '', segmented: false, value: m.blend,
          options: LS.look.BLENDS.map(function (b) { return { value: b, label: blendLabel(b) }; }),
          onChange: function (v) { S.setPass(id, { blend: v }, { final: true, source: 'passes' }); }
        });
        blendWrap.appendChild(r.blend.el);
      }
      r.src = h('button', { type: 'button', class: 'icon-btn icon-btn-sm pass-src' });
      r.src.addEventListener('click', function (e) {
        e.stopPropagation();
        var p = S.getPass(id);
        if (p) S.setPass(id, { source: LS.look.passSource(p) === 'previous' ? 'original' : 'previous' }, { final: true, source: 'passes' });
      });
      el.appendChild(r.src);
      el.appendChild(more);
      el.appendChild(h('div', { class: 'pass-ctl' }, opWrap, blendWrap));
    }

    eye.addEventListener('click', function (e) { e.stopPropagation(); S.togglePass(id); });
    more.addEventListener('click', function (e) { e.stopPropagation(); openPassMenu(id); });
    el.addEventListener('click', function (e) {
      if (isControl(e.target, el)) return;
      S.selectPass(id);
    });
    el.addEventListener('contextmenu', function (e) {
      if (isControl(e.target, el)) return; // fields keep their own menu (the name while renaming, too)
      e.preventDefault();
      openPassMenu(id, { x: e.clientX, y: e.clientY });
    });
    nameEl.addEventListener('dblclick', function (e) { e.preventDefault(); startRename(id); });
    el.addEventListener('keydown', onRowKey);
    el.addEventListener('focusin', function () { if (currentId !== id) syncTabs(id); });
    if (multi) {
      grab.addEventListener('dragstart', function (e) { onDragStart(e, id); });
      grab.addEventListener('dragend', onDragEnd);
    }
    rows[id] = r;
    return r;
  }

  /**
   * Opens the "…" menu of pass `id` (at `at` for a right-click, else under its "…" button). The
   * row takes the focus first, so the menu gives it back to the row when it closes: the row's
   * keys (Delete, E…) then act on the pass, never on the selected tool.
   */
  function openPassMenu(id, at) {
    var r = rows[id];
    if (!r) return;
    focusRow(id);
    if (at) D.menu(at, PS.passMenuItems(id));
    else D.menu(r.more, PS.passMenuItems(id), { align: 'right' });
  }

  /** True when `t` is (inside) one of the row's controls, which keep their clicks to themselves. */
  function isControl(t, row) {
    for (var n = t; n && n !== row; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      var tag = n.tagName;
      if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'INPUT') return true;
      if (n.classList && (n.classList.contains('gx-w') || n.classList.contains('pass-opacity') || n.classList.contains('pass-blend'))) return true;
    }
    return false;
  }

  function patchRow(r, m, n) {
    var hidden = !m.enabled;
    r.el.classList.toggle('is-on', m.active);
    r.el.classList.toggle('is-muted', hidden);
    r.el.setAttribute('aria-current', m.active ? 'true' : 'false');
    var where = n > 1 ? ' (' + (m.top ? 'top' : m.bottom ? 'bottom' : 'pass ' + (m.index + 1) + ' of ' + n) + ')' : '';
    r.el.setAttribute('aria-label', m.name + where + (n > 1 || m.opacity < 1 ? ', ' + Math.round(m.opacity * 100) + '% ' + m.blendLabel : '') + (hidden ? ', hidden' : ''));
    if (!r.editing && r.nameEl.textContent !== m.name) r.nameEl.textContent = m.name;
    var reads = m.sourceShown && m.source === 'previous' ? 'the passes below' : 'the original image';
    r.grab.title = m.name + ' — ' + toolsText(m.tools) + (n > 1 ? ' · ' + Math.round(m.opacity * 100) + '% ' + m.blendLabel + ' · reads ' + reads : '') +
      (hidden ? ' · hidden' : '') + '\n' + (m.active ? 'The chain shows its tools' : 'Click to show its tools in the chain') +
      (n > 1 ? ' · drag to reorder' : '') + ' · double-click to rename';
    if (r.subEl) r.subEl.textContent = toolsText(m.tools);
    if (r.eye.getAttribute('data-on') !== String(!hidden)) {
      r.eye.setAttribute('data-on', String(!hidden));
      D.empty(r.eye).appendChild(D.icon(hidden ? 'eyeOff' : 'eye', 14));
    }
    r.eye.title = hidden ? 'Show this pass (E)' : 'Hide this pass (E)';
    r.eye.setAttribute('aria-label', (hidden ? 'Show ' : 'Hide ') + m.name);
    r.eye.setAttribute('aria-pressed', hidden ? 'false' : 'true');
    r.more.setAttribute('aria-label', 'More actions for ' + m.name);
    if (r.slider) {
      r.slider.setValue(m.opacity);
      var track = D.$('[role="slider"]', r.slider.el), num = D.$('input', r.slider.el);
      if (track) track.setAttribute('aria-label', 'Opacity of ' + m.name);
      if (num) num.setAttribute('aria-label', 'Opacity of ' + m.name + ' (percent)');
    }
    if (r.blend) {
      r.blend.setValue(m.blend);
      var sel = D.$('select', r.blend.el);
      if (sel) sel.setAttribute('aria-label', 'Blend mode of ' + m.name);
    }
    if (r.src) {
      var prev = m.source === 'previous';
      r.src.classList.toggle('is-hidden', !m.sourceShown);
      r.src.disabled = !m.sourceShown;
      r.src.setAttribute('aria-pressed', prev ? 'true' : 'false');
      if (r.src.getAttribute('data-src') !== m.source) {
        r.src.setAttribute('data-src', m.source);
        D.empty(r.src).appendChild(sourceIcon(prev));
      }
      r.src.title = prev ? 'Reads the passes below — click to read the original image' : 'Reads the original image — click to read the passes below';
      r.src.setAttribute('aria-label', m.name + ' reads ' + (prev ? 'the passes below' : 'the original image'));
    }
    var bad = !!error && error.passId === m.id;
    r.el.classList.toggle('is-error', bad);
    r.errEl.hidden = !bad;
    r.errEl.title = bad ? '“' + (error.toolName || 'A tool') + '” in this pass could not render' : '';
  }

  /**
   * Builds the rows when the passes (or simple / stacked, PS.simpleMode) changed, else updates
   * them in place. `recheck`: the look was replaced (load, undo / redo), so the mode is decided again.
   */
  function render(recheck) {
    if (!listEl || !S.look) return;
    var model = PS.rowModel(S.look, S.pass() ? S.pass().id : null);
    var n = model.length, simple = PS.simpleMode(S.look, built, recheck === true);
    var ids = idsOf(S.look);
    if (!built || built.ids !== ids || built.simple !== simple) {
      var a = document.activeElement;
      var hadFocus = a && listEl.contains(a) && a.closest ? a.closest('.pass-row') : null;
      var focusId = hadFocus ? hadFocus.getAttribute('data-id') : null;
      destroyRows();
      D.empty(listEl);
      model.forEach(function (m) { listEl.appendChild(buildRow(m, simple, n > 1).el); });
      if (dropEl.parentNode !== (area || listEl)) (area || listEl).appendChild(dropEl);
      built = { ids: ids, simple: simple };
      root.classList.toggle('is-simple', simple);
      root.classList.toggle('is-stack', !simple);
      // Keep the keyboard in the list: on the same row, or the active one when that row went.
      if (hadFocus) focusRow(rows[focusId] ? focusId : (S.pass() ? S.pass().id : null));
    }
    model.forEach(function (m) { if (rows[m.id]) patchRow(rows[m.id], m, n); });
    countEl.textContent = n > 1 ? String(n) : '';
    countEl.title = n > 1 ? n + ' passes, the top one first' : '';
    addBtn.disabled = n >= LS.look.MAX_PASSES;
    addBtn.title = addBtn.disabled ? 'A look holds at most ' + LS.look.MAX_PASSES + ' passes' : 'Add a pass: an empty one or a saved look';
    syncTabs(null);
    syncBake();
  }
  PS.render = render;

  /**
   * Shows the "Baked" tag when PS.strengthBaked(). Its sentence also reaches keyboard and
   * screen-reader users: while baked, the Strength slider (track and number field) is described
   * by a visually hidden copy of it (no extra Tab stop).
   */
  function syncBake() {
    if (!bakeEl) return;
    var baked = PS.strengthBaked();
    bakeEl.hidden = !baked;
    bakeDesc.hidden = !baked; // read once (the visible tag is aria-hidden), and only while it shows
    root.classList.toggle('has-bake', baked); // the simple column makes room for the tag
    D.$$('[role="slider"], input', strengthSlot).forEach(function (el) {
      var ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (x) { return x && x !== BAKE_DESC_ID; });
      if (baked) ids.push(BAKE_DESC_ID);
      if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
      else el.removeAttribute('aria-describedby');
    });
  }

  function onPassChanged() {
    render();
    var p = S.pass();
    if (p && rows[p.id]) scrollIntoView(rows[p.id].el);
  }

  // ---------------------------------------------------------------------------
  // Rename
  // ---------------------------------------------------------------------------
  function startRename(id) {
    var r = rows[id], p = S.getPass(id);
    if (!r || !p || r.editing) return;
    var input = h('input', { type: 'text', class: 'field pass-name-input', value: p.name, maxlength: '60', spellcheck: 'false', 'aria-label': 'Pass name' });
    r.editing = true;
    r.grab.draggable = false;
    r.nameEl.hidden = true;
    r.grab.insertBefore(input, r.nameEl);
    input.focus();
    input.select();
    var done = false;
    // Enter / Escape put the keyboard back on the row; a blur (a click elsewhere) commits and
    // leaves the focus where it went, so the next keys never land on the row's shortcuts.
    function finish(commit, refocus) {
      if (done) return;
      done = true;
      var v = input.value.trim();
      D.remove(input);
      r.editing = false;
      r.nameEl.hidden = false;
      if (r.grab.querySelector('.pass-grip')) r.grab.draggable = true;
      if (commit && v && S.getPass(id) && v !== S.getPass(id).name) S.setPass(id, { name: v }, { final: true, source: 'passes' });
      if (refocus) focusRow(id);
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false, true); }
      // The row's keys (F2, Delete, arrows) and the plain global shortcuts stay out; Cmd/Ctrl
      // shortcuts (Cmd+S…) go on to the app, which also stops the browser's own.
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
    });
    input.addEventListener('blur', function () { finish(true, false); });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('dblclick', function (e) { e.stopPropagation(); });
  }

  // ---------------------------------------------------------------------------
  // Keyboard on a focused row
  // ---------------------------------------------------------------------------
  /**
   * Keys on a row: the row itself, or one of its own buttons (eye, source, "…"), whose Enter /
   * Space stay theirs but whose E, Delete / Backspace, F2 and Shift+F10 act on the pass (not on
   * the selected tool, as the global shortcuts would). Keys in the slider, the blend mode and
   * the rename field stay with them.
   */
  function onRowKey(e) {
    var row = e.currentTarget, id = row.getAttribute('data-id'), r = rows[id];
    if (!S.getPass(id)) return;
    var onRow = e.target === row;
    if (!onRow && !(r && (e.target === r.eye || e.target === r.src || e.target === r.more))) return;
    var k = e.key, mod = e.metaKey || e.ctrlKey;
    var list = D.$$('.pass-row', listEl), i = list.indexOf(row);
    if (onRow && (k === 'Enter' || k === ' ')) {
      e.preventDefault();
      S.selectPass(id);
    } else if (onRow && (k === 'ArrowUp' || k === 'ArrowDown') && !mod) {
      e.preventDefault();
      if (e.altKey) { move(id, k === 'ArrowUp' ? 1 : -1); return; }
      var t = list[i + (k === 'ArrowUp' ? -1 : 1)];
      if (t) { t.focus(); scrollIntoView(t); }
    } else if (onRow && (k === 'Home' || k === 'End') && !mod && !e.altKey) {
      e.preventDefault();
      var f = k === 'Home' ? list[0] : list[list.length - 1];
      if (f) { f.focus(); scrollIntoView(f); }
    } else if (k === 'F2') {
      e.preventDefault();
      startRename(id);
    } else if ((k === 'e' || k === 'E') && !mod && !e.altKey) {
      e.preventDefault();
      e.stopPropagation(); // not the selected tool's E
      S.togglePass(id);
    } else if ((k === 'Delete' || k === 'Backspace') && !mod) {
      e.preventDefault();
      e.stopPropagation(); // not the selected tool's Delete
      if (e.repeat || passesOf().length <= 1) return;
      var next = list[i + 1] || list[i - 1];
      var nextId = next ? next.getAttribute('data-id') : null;
      S.removePass(id);
      focusRow(nextId);
    } else if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) {
      e.preventDefault();
      openPassMenu(id);
    }
  }

  // ---------------------------------------------------------------------------
  // Drag & drop: reordering rows, saved looks from My Looks
  // ---------------------------------------------------------------------------
  function onDragStart(e, id) {
    var r = rows[id];
    if (!r || r.editing) { e.preventDefault(); return; }
    try {
      e.dataTransfer.effectAllowed = 'copyMove'; // Option/Alt at the drop duplicates the pass
      e.dataTransfer.setData('text/plain', 'chimerafx-pass:' + id);
      e.dataTransfer.setData(PASS_MIME, id);
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(r.el, 24, 13);
    } catch (err) { /* some engines restrict custom types */ }
    dragId = id;
    setTimeout(function () { if (dragId === id && rows[id]) rows[id].el.classList.add('is-dragging'); }, 0);
    var p = S.getPass(id);
    S.setDrag({ kind: 'pass', id: id, name: p ? p.name : '', stages: [] });
  }

  function onDragEnd() {
    dragId = null;
    D.$$('.pass-row.is-dragging', listEl).forEach(function (el) { el.classList.remove('is-dragging'); });
    hideSlot();
    setCopyDrag(false);
    if (S.drag && S.drag.kind === 'pass') S.setDrag(null);
  }

  /** While an Option/Alt-drag duplicates a pass, its card stays undimmed: the original stays (as a chip's does). */
  function setCopyDrag(on) { if (root) root.classList.toggle('is-copy-drag', !!on); }

  /**
   * The drop effect of a pass dragged over the panel: 'copy' with Option (Alt) held, else 'move'.
   * Option on a full look copies nothing (the drop says why), so no copy cursor, but the effect
   * must stay one the drag allows: while Option is down macOS lets a drag only copy (the
   * dragover's effectAllowed says 'copy'), and a drop effect outside it makes the browser refuse
   * the drop, toast and all.
   */
  function passDropEffect(e, alt, copy) {
    if (copy) return 'copy';
    var a = '';
    try { a = String((e.dataTransfer && e.dataTransfer.effectAllowed) || ''); } catch (err) { a = ''; }
    return !alt || !a || /move|all|uninitialized/i.test(a) ? 'move' : 'copy';
  }

  /** What is being dragged over the panel: 'pass' (reorder), 'look' (stack a saved look) or null. */
  function dragKind(e) {
    var d = S.drag;
    if (d && d.kind === 'pass' && S.getPass(d.id)) return 'pass';
    return PS.isLookDrag(e) ? 'look' : null;
  }

  /**
   * The drop slot under clientY (0 = above the top row … n = below the bottom row), over the
   * cards or their rows of tools alike; the heads above them mean the top. The simple panel
   * always stacks on top, as its hint says (below its one pass, at 100% Normal, a saved look
   * would be hidden).
   */
  function slotAt(e) {
    if (built && built.simple) return 0;
    var list = D.$$('.pass-row', listEl);
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) return i;
    }
    return list.length;
  }

  /**
   * Shows the insertion line at `slot` (null hides it): in the gap above that card (below the
   * last one for n), across the whole drop area (the chain's table: cards and rows).
   */
  function showSlot(slot) {
    if (!dropEl) return;
    previewing = false;
    var list = D.$$('.pass-row', listEl);
    if (slot === null || slot === undefined || !list.length) { hideSlot(); return; }
    var host = dropEl.parentNode || listEl;
    // The table scrolls inside the chain's scroller (its box moves with the cards); the panel's
    // own list scrolls itself.
    var top = host.getBoundingClientRect().top - (host === listEl ? listEl.scrollTop : 0), y;
    if (slot < list.length) y = list[slot].getBoundingClientRect().top - top - 2;
    else y = list[list.length - 1].getBoundingClientRect().bottom - top + 2;
    dropEl.style.transform = 'translateY(' + Math.round(y) + 'px)';
    dropEl.hidden = false;
  }
  function hideSlot() { previewing = false; if (dropEl) dropEl.hidden = true; }
  var previewing = false;            // the line shows Top's drop (on top of the stack)
  var previewScroll = null;          // the scroller's scrollTop before that preview showed the top
  /**
   * Previews where a saved look dropped on Top lands (on top of the stack): the line above the
   * top row, scrolled to show it (a lower active pass may have scrolled the top away). false
   * hides that preview and gives the scroll back.
   */
  PS.previewDrop = function (on) {
    var box = scroller || listEl;
    if (!box) return;
    if (on) {
      if (!previewing) previewScroll = box.scrollTop;
      box.scrollTop = 0;
      showSlot(0);
      previewing = true;
    } else if (previewing) { // the panel's own line (the drag moved onto it) stays, and so does its scroll
      hideSlot();
      if (previewScroll !== null) box.scrollTop = previewScroll;
      previewScroll = null;
    }
  };

  function onPanelDragOver(e) {
    var kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    // Option (Alt on Windows) duplicates a dragged pass instead of moving it, as in Photoshop.
    var alt = kind === 'pass' && !!e.altKey, copy = alt && !full();
    if (kind === 'pass') setCopyDrag(copy);
    try { e.dataTransfer.dropEffect = kind === 'pass' ? passDropEffect(e, alt, copy) : PS.lookDropEffect(e); } catch (err) { /* ignore */ }
    if (alt && !copy) { hideSlot(); return; } // a full look: nothing lands, the drop says why
    var slot = slotAt(e);
    if (kind === 'pass' && !copy) {
      var from = LS.look.passIndex(S.look, S.drag.id), n = passesOf().length;
      if (PS.moveIndex(from, slot, n) === from) { hideSlot(); return; }
    }
    showSlot(slot);
  }

  function onPanelDrop(e) {
    var kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    var slot = slotAt(e), n = passesOf().length;
    hideSlot();
    if (kind === 'pass' && e.altKey) {
      var src = S.drag.id;
      S.setDrag(null);
      var dup = S.duplicatePassTo(src, PS.insertIndex(slot, n));
      if (dup) focusRow(dup.id);
      else if (full()) D.toast('A look holds at most ' + LS.look.MAX_PASSES + ' passes.', { kind: 'info' });
      return;
    }
    if (kind === 'pass') {
      var id = S.drag.id, from = LS.look.passIndex(S.look, id);
      S.setDrag(null);
      var to = PS.moveIndex(from, slot, n);
      if (to !== from) S.movePass(id, to);
      focusRow(id);
      return;
    }
    PS.dropLook(e, PS.insertIndex(slot, n));
  }

  function onDragState(d) {
    if (!root) return;
    root.classList.toggle('is-look-drag', !!d && d.kind === 'look');
    if (!d) { hideSlot(); setCopyDrag(false); dragId = null; D.$$('.pass-row.is-dragging', listEl).forEach(function (el) { el.classList.remove('is-dragging'); }); }
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  /**
   * Builds the panel into `container` (70-chain.js creates it as the first column of the
   * chain footer's table). opts (all optional): `area`, the element whose drags of saved looks
   * and passes the panel takes, slot by height (the chain's table; default the panel itself),
   * where the insertion line goes; `scroller`, the box that scrolls the cards (default the
   * panel's own list); `reveal(el)`, scrolls a card into view (default: in that box). Returns
   * the element the global Strength goes into (PS.strengthSlot()).
   */
  PS.init = function (container, opts) {
    opts = opts || {};
    root = container;
    area = opts.area || null;
    scroller = opts.scroller || null;
    revealFn = typeof opts.reveal === 'function' ? opts.reveal : null;
    root.classList.add('chain-passes');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Passes');
    countEl = h('span', { class: 'pass-num' });
    addBtn = h('button', {
      type: 'button', class: 'icon-btn icon-btn-sm pass-add', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      title: 'Add a pass: an empty one or a saved look', 'aria-label': 'Add a pass'
    }, D.icon('plus', 14));
    strengthSlot = h('div', { class: 'pass-strength' });
    bakeEl = h('span', { class: 'pass-bake', hidden: true, title: BAKE_TEXT, 'aria-hidden': 'true' }, 'Baked');
    bakeDesc = h('span', { class: 'chain-vh', id: BAKE_DESC_ID, hidden: true }, 'Baked: ' + BAKE_TEXT);
    listEl = h('div', { class: 'pass-list', role: 'list', 'aria-label': 'Passes, top first' });
    dropEl = h('div', { class: 'pass-drop', hidden: true, 'aria-hidden': 'true' });
    // The list holds list items only (the cards); the simple card carries the hint button on its
    // second line, and the insertion line, dropEl, sits in the drop area, aria-hidden.
    hintEl = h('button', { type: 'button', class: 'pass-hint', title: 'Stack another pass of effects on this one, at its own opacity' },
      h('span', { class: 'pass-hint-idle' }, '+ stack a pass'), h('span', { class: 'pass-hint-drop' }, 'Drop to stack it on top'));
    root.appendChild(h('div', { class: 'pass-head' },
      h('span', { class: 'pass-title' }, 'Passes'), countEl, addBtn, strengthSlot, bakeEl, bakeDesc));
    root.appendChild(listEl);
    (area || listEl).appendChild(dropEl);

    addBtn.addEventListener('click', function () { D.menu(addBtn, PS.addMenuItems()); });
    hintEl.addEventListener('click', function () { D.menu(hintEl, PS.addMenuItems()); });
    var target = area || root;
    target.addEventListener('dragenter', onPanelDragOver);
    target.addEventListener('dragover', onPanelDragOver);
    // Leaving the area hides its line, but not Top's preview (the drag moved onto Top, whose
    // dragenter comes first).
    target.addEventListener('dragleave', function (e) { if ((!e.relatedTarget || !target.contains(e.relatedTarget)) && !previewing) hideSlot(); });
    target.addEventListener('drop', onPanelDrop);

    render();
    S.on('look', function (e) {
      if (!e) return;
      if (e.kind === 'params') { if (e.final) syncBake(); return; }
      if (e.kind === 'meta') return;
      if (e.kind === 'strength') { syncBake(); return; }
      render(e.kind === 'replace');
    });
    S.on('pass', onPassChanged);
    S.on('drag', onDragState);
    S.on('image', syncBake);
    S.on('applyOptions', syncBake);
    S.on('renderError', function (e) {
      var p = e && e.toolId ? S.passOfTool(e.toolId) : null;
      error = p ? { passId: p.id, toolName: e.toolName || '' } : null;
      render();
    });
    S.on('frame', function () { if (error) { error = null; render(); } });
    return strengthSlot;
  };

  /** The element in the panel's head that holds the global Strength slider (null before init). */
  PS.strengthSlot = function () { return strengthSlot || null; };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/75-library.js ---- */
/*
 * ChimeraFX Studio — tool library (UI.library).
 *
 * Every registered tool (ChimeraFX.listTools()), grouped by def.group, searchable by
 * name / group / description / stage. Click (or Enter) adds the tool to its
 * default stage — or to the selected tool's stage, right after it, when allowed
 * (ChimeraFX.stageAllows: a selected Top tool makes clicks add into Top) — in the
 * active pass, and selects it. Items are draggable onto chain zones. The stage badges
 * show a tool's five home stages; every tool may also go in Top.
 *
 * After Film, a "LUTs" group (folded by default) lists the built-in LUTs
 * (ChimeraFX.lutLibrary) by category, each with a thumbnail on the current image (UI.luts).
 * Click, Enter or a drag adds a LUT tool holding that built-in: camera log conversions at
 * the start of Subject, creative LUTs at the end of Post (a drag goes where it is dropped).
 * The search matches LUT names too.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var L = UI.library = {};
  var GROUP_ORDER = ['Light & Tone', 'Color', 'Film', 'Optics', 'Lens', 'Texture', 'Finishing'];
  var LUT_GROUP = 'LUTs', LUT_AFTER = 'Film';

  var root, searchEl, listEl, countEl;
  var collapsed = Object.create(null);
  collapsed[LUT_GROUP] = true; // the built-in LUTs start folded away
  var query = '';

  function groupRank(g) {
    var i = GROUP_ORDER.indexOf(g);
    return i < 0 ? GROUP_ORDER.length : i;
  }

  function groupedTools() {
    var groups = Object.create(null), names = [];
    LS.listTools().forEach(function (def) {
      var g = def.group || 'Other';
      if (!groups[g]) { groups[g] = []; names.push(g); }
      groups[g].push(def);
    });
    names.sort(function (a, b) { return (groupRank(a) - groupRank(b)) || (a < b ? -1 : (a > b ? 1 : 0)); });
    return names.map(function (n) { return { name: n, tools: groups[n] }; });
  }

  function matches(def, q) {
    if (!q) return true;
    var hay = [def.name, def.type, def.group, def.description].concat(def.stages.map(S.stageLabel)).join(' ').toLowerCase();
    return q.split(/\s+/).every(function (w) { return hay.indexOf(w) >= 0; });
  }

  /** Where a click on a library tool should insert it. */
  function target(def) {
    var sel = S.selectedTool();
    if (sel && LS.stageAllows(def, sel.stage)) return { stage: sel.stage, index: S.indexInStage(sel) + 1 };
    return { stage: def.defaultStage, index: undefined };
  }

  L.addTool = function (type) {
    var def = LS.getTool(type);
    if (!def) return null;
    var t = target(def);
    var tool = S.addTool(type, t.stage, t.index);
    if (tool) S.emit('showControls');
    return tool;
  };

  // Badges show the home stages only: an 'any' stage (Top) takes every tool.
  function stagesBadge(def) {
    return h('span', { class: 'lib-stages', 'aria-hidden': 'true' }, LS.STAGES.filter(function (st) { return !st.any; }).map(function (st) {
      var on = def.stages.indexOf(st.id) >= 0;
      return h('span', { class: ['lib-stage', on && 'is-on', def.defaultStage === st.id && 'is-default'], title: st.label + (on ? '' : ' (not allowed)') }, st.label.charAt(0));
    }));
  }

  /** 'Stages: Subject, Camera, Post, or Top' */
  function stagesText(def) {
    var any = LS.allowedStages(def).filter(function (s) { return def.stages.indexOf(s) < 0; });
    return 'Stages: ' + def.stages.map(S.stageLabel).join(', ') + (any.length ? ', or ' + any.map(S.stageLabel).join(', ') : '');
  }

  function item(def) {
    var el = h('div', {
      class: 'lib-item', role: 'button', tabindex: '0', draggable: 'true', 'data-type': def.type,
      title: (def.description || def.name) + '\n' + stagesText(def)
    },
    h('span', { class: 'lib-icon' }, D.toolIcon(def.icon, 16)),
    h('span', { class: 'lib-text' },
      h('span', { class: 'lib-name' }, def.name),
      def.description ? h('span', { class: 'lib-desc' }, def.description) : null),
    stagesBadge(def),
    h('span', { class: 'lib-kind', title: def.kind === 'spatial' ? 'Spatial tool (not included in .cube exports)' : 'Color tool' }, def.kind === 'spatial' ? 'S' : ''));
    el.addEventListener('click', function () { L.addTool(def.type); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); L.addTool(def.type); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveFocus(el, e.key === 'ArrowDown' ? 1 : -1); }
    });
    el.addEventListener('dragstart', function (e) {
      try {
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('text/plain', 'chimerafx-new:' + def.type);
        e.dataTransfer.setData('application/x-chimerafx-new', def.type);
      } catch (err) { /* ignore */ }
      // After the browser has captured the drag image, so the ghost isn't drawn faded.
      setTimeout(function () { if (S.drag && S.drag.kind === 'new') el.classList.add('is-drag-source'); }, 0);
      S.setDrag({ kind: 'new', type: def.type, stages: LS.allowedStages(def), name: def.name });
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      S.setDrag(null);
    });
    return el;
  }

  // ---------------------------------------------------------------------------
  // Built-in LUTs
  // ---------------------------------------------------------------------------
  function lutLib() { return LS.lutLibrary || null; }
  function lutMatches(e, q) {
    if (UI.luts && typeof UI.luts.matches === 'function') return UI.luts.matches(e, q);
    return !q || (e.name + ' ' + e.category).toLowerCase().indexOf(q) >= 0;
  }

  /** The built-in LUTs matching search `q`, by category: [{ category, entries }]. */
  L.lutGroups = function (q) {
    var lib = lutLib();
    if (!lib || !LS.getTool('lut')) return [];
    q = String(q || '').trim().toLowerCase();
    return lib.categories().map(function (c) {
      return { category: c, entries: lib.list({ category: c }).filter(function (e) { return lutMatches(e, q); }) };
    }).filter(function (g) { return g.entries.length > 0; });
  };

  /** Where a library LUT goes: camera log conversions first in Subject, creative LUTs at the end of Post. */
  L.lutTarget = function (entry) {
    return entry && entry.kind === 'camera' ? { stage: 'subject', index: 0 } : { stage: 'post', index: undefined };
  };

  /** Adds a LUT tool holding built-in `id` (see lutTarget) to the active pass and selects it. */
  L.addLut = function (id) {
    var lib = lutLib(), entry = lib && lib.latest(id);
    if (!entry || !LS.getTool('lut')) return null;
    var t = L.lutTarget(entry);
    var tool = S.addTool('lut', t.stage, t.index, { lut: lib.ref(entry) });
    if (tool) S.emit('showControls');
    return tool;
  };

  function lutItem(e) {
    var lib = lutLib(), def = LS.getTool('lut');
    var camera = e.kind === 'camera';
    var canvas = h('canvas', { width: 16, height: 9 });
    var el = h('div', {
      class: 'lib-item lib-lut', role: 'button', tabindex: '0', draggable: 'true', 'data-lut': e.id,
      title: e.name + '\n' + e.description + '\n' + (camera ? 'Adds a LUT tool at the start of Subject.' : 'Adds a LUT tool to Post.')
    },
    h('span', { class: 'lib-lut-thumb' }, canvas),
    h('span', { class: 'lib-text' }, h('span', { class: 'lib-name' }, e.name)));
    el.addEventListener('click', function () { L.addLut(e.id); });
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); L.addLut(e.id); }
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(el, ev.key === 'ArrowDown' ? 1 : -1); }
    });
    el.addEventListener('dragstart', function (ev) {
      try {
        ev.dataTransfer.effectAllowed = 'copy';
        ev.dataTransfer.setData('text/plain', 'chimerafx-lut:' + e.id);
        ev.dataTransfer.setData('application/x-chimerafx-new', 'lut');
        ev.dataTransfer.setData('application/x-chimerafx-lut', e.id);
      } catch (err) { /* ignore */ }
      setTimeout(function () { if (S.drag && S.drag.kind === 'new') el.classList.add('is-drag-source'); }, 0);
      // The chain adds S.drag.params to the new tool.
      S.setDrag({ kind: 'new', type: 'lut', stages: LS.allowedStages(def), name: e.name, params: { lut: lib.ref(e) } });
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      S.setDrag(null);
    });
    if (UI.luts && typeof UI.luts.thumbInto === 'function') UI.luts.thumbInto(canvas, e);
    return el;
  }

  /** The "LUTs" group for search `q` (null when nothing matches). Rows are built when it opens. */
  function lutSection(q) {
    var groups = L.lutGroups(q);
    var count = groups.reduce(function (n, g) { return n + g.entries.length; }, 0);
    if (!count) return null;
    var isCollapsed = !q && collapsed[LUT_GROUP];
    var head = h('button', { type: 'button', class: 'lib-group-head', 'aria-expanded': isCollapsed ? 'false' : 'true', title: 'Built-in LUTs: click one to add a LUT tool, or drag it onto a stage' },
      h('span', { class: 'lib-chev' }, D.icon('chevronDown', 12)),
      h('span', { class: 'lib-group-name' }, LUT_GROUP),
      h('span', { class: 'lib-group-count' }, String(count)));
    var body = h('div', { class: 'lib-group-body lib-luts' });
    var sec = h('section', { class: ['lib-group', 'lib-group-luts', isCollapsed && 'is-collapsed'] }, head, body);
    function fill() {
      if (body.firstChild) return;
      groups.forEach(function (g) {
        body.appendChild(h('div', { class: 'lib-subhead' }, g.category));
        g.entries.forEach(function (e) { body.appendChild(lutItem(e)); });
      });
    }
    if (!isCollapsed) fill();
    head.addEventListener('click', function () {
      if (q) return;
      collapsed[LUT_GROUP] = !collapsed[LUT_GROUP];
      if (!collapsed[LUT_GROUP]) fill();
      sec.classList.toggle('is-collapsed', !!collapsed[LUT_GROUP]);
      head.setAttribute('aria-expanded', collapsed[LUT_GROUP] ? 'false' : 'true');
    });
    return { el: sec, count: count };
  }

  /** Enter in the search or on an item: a tool row adds its tool, a LUT row its LUT. */
  function activate(item) {
    var lut = item.getAttribute('data-lut');
    if (lut) L.addLut(lut); else L.addTool(item.getAttribute('data-type'));
  }

  function visibleItems() { return D.$$('.lib-item', listEl).filter(function (x) { return x.offsetParent !== null; }); }
  function moveFocus(from, dir) {
    var list = visibleItems(), i = list.indexOf(from) + dir;
    if (i < 0) { searchEl.focus(); return; }
    if (i < list.length) list[i].focus();
  }

  function render() {
    D.empty(listEl);
    var q = query.trim().toLowerCase();
    var total = 0;
    var luts = lutSection(q), lutsPlaced = !luts;
    function placeLuts() { if (!lutsPlaced) { listEl.appendChild(luts.el); lutsPlaced = true; } }
    groupedTools().forEach(function (g) {
      var tools = g.tools.filter(function (d) { return matches(d, q); });
      if (!tools.length) return;
      if (groupRank(g.name) > groupRank(LUT_AFTER)) placeLuts(); // right after Film
      total += tools.length;
      var isCollapsed = !q && collapsed[g.name];
      var head = h('button', { type: 'button', class: 'lib-group-head', 'aria-expanded': isCollapsed ? 'false' : 'true' },
        h('span', { class: 'lib-chev' }, D.icon('chevronDown', 12)),
        h('span', { class: 'lib-group-name' }, g.name),
        h('span', { class: 'lib-group-count' }, String(tools.length)));
      var body = h('div', { class: 'lib-group-body' }, tools.map(item));
      var sec = h('section', { class: ['lib-group', isCollapsed && 'is-collapsed'] }, head, body);
      head.addEventListener('click', function () {
        if (q) return;
        collapsed[g.name] = !collapsed[g.name];
        sec.classList.toggle('is-collapsed', !!collapsed[g.name]);
        head.setAttribute('aria-expanded', collapsed[g.name] ? 'false' : 'true');
      });
      listEl.appendChild(sec);
    });
    placeLuts();
    if (!total && !luts) {
      listEl.appendChild(h('div', { class: 'panel-empty' },
        LS.listTools().length ? 'No tools match “' + query.trim() + '”.' : 'No tools are registered in the engine yet.'));
    }
    countEl.textContent = total + (total === 1 ? ' tool' : ' tools') + (q && luts ? ' · ' + luts.count + (luts.count === 1 ? ' LUT' : ' LUTs') : '');
  }
  L.render = render;

  L.focusSearch = function () { if (searchEl) { searchEl.focus(); searchEl.select(); } };

  L.init = function (container) {
    root = container;
    searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search tools', 'aria-label': 'Search tools', spellcheck: 'false', autocomplete: 'off' });
    countEl = h('span', { class: 'lib-count' });
    listEl = h('div', { class: 'lib-list' });
    var clear = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    root.appendChild(h('div', { class: 'lib-top' },
      h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clear),
      countEl));
    root.appendChild(listEl);
    var update = D.debounce(function () { query = searchEl.value; render(); root.classList.toggle('has-query', !!query); }, 80);
    searchEl.addEventListener('input', update);
    clear.addEventListener('click', function () { searchEl.value = ''; query = ''; render(); root.classList.remove('has-query'); searchEl.focus(); });
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); update.flush(); var f = visibleItems()[0]; if (f) f.focus(); }
      else if (e.key === 'Enter') { e.preventDefault(); update.flush(); var first = visibleItems()[0]; if (first) activate(first); }
      else if (e.key === 'Escape' && searchEl.value) { e.preventDefault(); e.stopPropagation(); clear.click(); }
    });
    render();
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/80-presets.js ---- */
/*
 * ChimeraFX Studio — My Looks, the saved-looks sidebar (UI.presets).
 *
 * The left panel lists only the user's own looks (the product ships none). Top bar: search
 * (name, folder, notes and the names of the tools in every pass and Top) with a "…" menu
 * (Import looks…, Export all looks…), then a folder select (only once a folder exists) and
 * Save look. Below, the saved looks as cards: a thumbnail rendered on the current image
 * (lazily, in idle time, on the renderer's ~180 px proxy; cached per image + look), the
 * name (up to two lines) and, for a stacked look, "3 passes" (the tool count is in the
 * tooltip). With "All looks" and folders the grid is split into sticky folder sections
 * (Unfiled last). Footer: "N saved looks".
 *
 * A card: click / Enter loads the look (undoable; a double-click loads it once), and so does
 * dropping it on the image (90-app) · right-click, "…" or Shift+F10 opens the menu: Load,
 * Stack on current look, Rename… (F2), Update with current look, Duplicate, Move to folder…,
 * Export look…, Delete… (Delete / Backspace) · arrows move between cards · it is draggable:
 * S.drag = { kind: 'look', lookId, name, stages: [] } plus the dataTransfer types
 * 'application/x-chimerafx-look' (the id) and 'text/plain' ('chimerafx-look:' + id), so the
 * passes can stack it by value (UI.presets.getLook).
 *
 * Storage: one list under UI.host.KEYS.userLooks (a frozen key) in UI.host.storage, in
 * display order (newest first; Update keeps a look's place). A record is a normalized
 * version 2 look + { userLookId, savedAt, createdAt }; its folder is look.category ('' =
 * Unfiled; the 'My Looks' category older builds wrote reads as Unfiled). Records are
 * replaced, never edited in place. Nothing the user saved is ever lost by a write:
 *  - the list is only written after it was read (in Photoshop the read waits for the image
 *    handshake), so a failed read never overwrites what is stored;
 *  - a stored value that is not a list of looks is first copied to 'chimerafx.userLooksBackup'
 *    ('chimerafx.userLooksBackup.<ms>' when that one holds another backup; a key that already
 *    holds the same text is used again); if the copy fails, saving stays off;
 *  - entries this build can't fully read (not an object, an unknown format, a newer version,
 *    an unknown tool type, more than LS.look.MAX_PASSES passes) are kept verbatim, never shown;
 *  - a write that fails (storage full) puts the list back to what is stored;
 *  - when the browser refuses storage on this page (blocked third-party data in Photopea's
 *    frame, all cookies blocked), My Looks works for the session only and never writes;
 *  - another window's change (a 'storage' event, browser and Photopea) is read again.
 * Look packs (.cfxlooks): { format: 'chimerafx.lookpack', version: 1, exportedAt, looks: [...] }.
 *
 * API: init(container) · saveCurrent() · load(id) · getLook(id) · list() · isPack(data) ·
 * importText(text, name) · reload() · render(). UI.presets.internal is the DOM-free data
 * layer, exposed for tests/ui-looks.test.mjs: it is not a contract for other modules.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var P = UI.presets = {};
  var I = P.internal = {};
  var STORE_KEY = UI.host.KEYS.userLooks;
  var LEGACY_FOLDER = 'My Looks';            // the category older builds wrote on every saved look
  var PACK_FORMAT = 'chimerafx.lookpack', PACK_VERSION = 1, PACK_EXT = '.cfxlooks';
  var PACK_NAME = 'ChimeraFX Looks' + PACK_EXT;
  var PACK_LUT_SIZE = 33;                    // cube size of the baked copy a built-in LUT travels with
  var DRAG_MIME = 'application/x-chimerafx-look';
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  var SAVE_KEY = IS_MAC ? '⌘S' : 'Ctrl+S';
  var DEL_KEY = IS_MAC ? '⌫' : 'Del';
  var ALL = 'all', UNFILED = 'unfiled', FOLDER = 'f:'; // folder select values ('f:' + name)

  I.LEGACY_FOLDER = LEGACY_FOLDER;
  I.PACK_FORMAT = PACK_FORMAT;
  I.PACK_VERSION = PACK_VERSION;
  I.PACK_EXT = PACK_EXT;
  I.PACK_NAME = PACK_NAME;
  I.DRAG_MIME = DRAG_MIME;

  // ===========================================================================
  // Data — no DOM in here (the UI below wraps it with dialogs and toasts)
  // ===========================================================================
  var BACKUP_KEY = 'chimerafx.userLooksBackup'; // + '.<ms>' when it already holds a backup
  var userLooks = [];        // records, in display order (newest first); a change makes a new array
  var storedList = [];       // the records as last read or written: a failed write goes back to them
  var unreadable = [];       // stored entries this build can't read or show: written back untouched
  var loadState = 'pending'; // 'pending' | 'ok' | 'failed'
  var sessionOnly = false;   // the browser refuses storage here: looks live in memory, nothing is written
  var loaded = Promise.resolve();
  var readSeq = 0;
  var notes = [];            // what reading found for the user: { kind: 'backup', key } | { kind: 'newer', count }
  var newerNoted = false;    // looks made with a newer ChimeraFX were mentioned (once a session)
  var backedUp = null;       // { raw, key }: the unreadable text already copied this session

  I.BACKUP_KEY = BACKUP_KEY;

  function now() { return Date.now(); }
  function newId() { return 'u_' + LS.util.uid('l'); }
  function lower(s) { return String(s === undefined || s === null ? '' : s).toLowerCase(); }
  /** Trimmed, single-spaced text. */
  function cleanName(s) { return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function folderOf(rec) { return rec && typeof rec.category === 'string' ? rec.category : ''; }
  /** A stored or imported category as a folder name: trimmed; the legacy 'My Looks' is Unfiled (''). */
  function migrateFolder(cat) { var c = cleanName(cat); return c === LEGACY_FOLDER ? '' : c; }
  function errText(err) { return err && err.message ? err.message : String(err); }

  function find(id) {
    for (var i = 0; i < userLooks.length; i++) if (userLooks[i].userLookId === id) return userLooks[i];
    return null;
  }
  function gone() { return new Error('That look is no longer in My Looks.'); }
  function notReady() {
    return new Error(loadState === 'failed'
      ? 'Your saved looks couldn’t be loaded, so saving is off. Use Try again in My Looks.'
      : 'Your saved looks are still loading. Try again in a moment.');
  }

  /** True when the look uses a tool type this build doesn't have: in a pass (v1: its tools) or in Top. */
  function hasUnknownTool(raw) {
    function bad(list) {
      return Array.isArray(list) && list.some(function (t) { return !!t && typeof t === 'object' && !!t.type && !LS.getTool(t.type); });
    }
    // The passes normalize reads: `passes` when it has any, else a version 1 `tools` chain.
    var passes = Array.isArray(raw.passes) && raw.passes.length ? raw.passes : null;
    if (passes ? passes.some(function (p) { return !!p && typeof p === 'object' && bad(p.tools); }) : bad(raw.tools)) return true;
    var top = raw.top;
    return !!top && typeof top === 'object' && bad(Array.isArray(top) ? top : top.tools);
  }

  /**
   * Why a stored entry is kept as it is instead of listed ('' when this build reads it fully):
   * 'not a look' (not a plain object: kept silently), 'format' (a format this build doesn't
   * know), 'version' (a newer look format), 'tools' (a tool type this build doesn't have) or
   * 'passes' (more than LS.look.MAX_PASSES). Normalizing such a look would lose what this build
   * doesn't understand, so it is never shown and is written back unchanged on every save.
   */
  function keptWhy(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not a look';
    if (!LS.look.isKnownFormat(raw.format)) return 'format';
    var v = Number(raw.version);
    if (isFinite(v) && v > LS.look.VERSION) return 'version';
    if (Array.isArray(raw.passes) && raw.passes.length > LS.look.MAX_PASSES) return 'passes';
    if (hasUnknownTool(raw)) return 'tools';
    return '';
  }
  I.keptWhy = keptWhy;

  /**
   * A stored entry -> a record (a normalized v2 look + userLookId, savedAt, createdAt), or null
   * for something that is not an object. Throws when the look can't be read.
   */
  function fromStored(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var rec = LS.look.normalize(raw).look;
    rec.category = migrateFolder(rec.category);
    rec.userLookId = typeof raw.userLookId === 'string' && raw.userLookId ? raw.userLookId : newId();
    rec.savedAt = typeof raw.savedAt === 'number' && isFinite(raw.savedAt) ? raw.savedAt : 0;
    rec.createdAt = typeof raw.createdAt === 'number' && isFinite(raw.createdAt) ? raw.createdAt : rec.savedAt;
    return rec;
  }
  I.fromStored = fromStored;

  // Built-in LUTs: bare references in My Looks, a baked copy in files. The Studio's one mapping
  // is UI.luts.compactLook / portableLook (the Look menu's import and export use it too); the
  // helpers below only stand in when UI.luts is not loaded.
  /** Maps every 'lut' param of every tool (each pass and Top) through fn, in place. */
  function mapLuts(look, fn) {
    LS.look.allTools(look).forEach(function (t) {
      var def = t && t.params ? LS.getTool(t.type) : null;
      if (!def) return;
      def.params.forEach(function (spec) {
        if (spec.type === 'lut' && t.params[spec.key]) t.params[spec.key] = fn(t.params[spec.key]);
      });
    });
    return look;
  }
  function compactLut(v) { return LS.lutLibrary ? LS.lutLibrary.compact(v) : v; }
  function portableLut(v) { return LS.lutLibrary ? LS.lutLibrary.portable(v, PACK_LUT_SIZE) : v; }
  /** `look` (or a copy of it) with each built-in LUT as a bare reference (LS.lutLibrary.compact). */
  function compactLook(look) {
    return UI.luts && typeof UI.luts.compactLook === 'function' ? UI.luts.compactLook(look) : mapLuts(look, compactLut);
  }
  /** `look` (or a copy of it) with each built-in LUT carrying a baked 33³ copy (LS.lutLibrary.portable). */
  function portableLook(look) {
    return UI.luts && typeof UI.luts.portableLook === 'function' ? UI.luts.portableLook(look, PACK_LUT_SIZE) : mapLuts(look, portableLut);
  }

  /** A look as it is kept in My Looks: a normalized copy, built-in LUTs as bare references. */
  function storable(look) { return compactLook(LS.look.normalize(S.clone(look)).look); }
  /**
   * A record as it goes into a file: a copy without the My Looks fields (the folder stays),
   * each built-in LUT with a baked copy of its cube (LS.lutLibrary.portable), so a build that
   * doesn't have it still renders it.
   */
  function exportable(rec) {
    var look = S.clone(rec);
    delete look.userLookId; delete look.savedAt; delete look.createdAt;
    return portableLook(look);
  }
  I.storable = storable;
  I.exportable = exportable;

  // Everything that changes a thumbnail: strength, every pass (settings + tools) and Top.
  // Memoized per record: records are replaced, not edited, when their content changes.
  var hashMemo = typeof WeakMap === 'function' ? new WeakMap() : null;
  function lookHash(rec) {
    var k = hashMemo ? hashMemo.get(rec) : null;
    if (!k) {
      k = LS.util.hashString(LS.util.stableStringify({ p: rec.passes, t: rec.top, s: rec.strength, c: rec.tools })).toString(36);
      if (hashMemo) hashMemo.set(rec, k);
    }
    return k;
  }

  // --- Folders -----------------------------------------------------------------
  function byName(a, b) {
    var c = String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
    return c || (a < b ? -1 : (a > b ? 1 : 0));
  }
  /** The distinct folder names of `list` (records), A-Z. */
  function foldersOf(list) {
    var seen = Object.create(null), out = [];
    (list || []).forEach(function (r) { var f = folderOf(r); if (f && !seen[f]) { seen[f] = true; out.push(f); } });
    return out.sort(byName);
  }
  /** Records by folder for the sections view: [{ folder, looks }] with folders A-Z, then Unfiled (folder ''). */
  function groupsOf(list) {
    var by = Object.create(null), unfiled = [];
    (list || []).forEach(function (r) {
      var f = folderOf(r);
      if (f) (by[f] = by[f] || []).push(r); else unfiled.push(r);
    });
    var out = Object.keys(by).sort(byName).map(function (f) { return { folder: f, looks: by[f] }; });
    if (unfiled.length) out.push({ folder: '', looks: unfiled });
    return out;
  }
  /** The spelling of an existing folder that matches `name` case-insensitively, else `name` itself. */
  function canonicalFolder(name, folders) {
    var n = cleanName(name);
    if (!n) return '';
    var list = folders || foldersOf(userLooks);
    for (var i = 0; i < list.length; i++) if (lower(list[i]) === lower(n)) return list[i];
    return n;
  }
  I.foldersOf = foldersOf;
  I.groupsOf = groupsOf;
  I.folderOf = folderOf;

  // --- Search ------------------------------------------------------------------
  /** The names the app gives passes by itself ('Base', 'Pass 3'): they say nothing about a look (every look has a 'Base'). */
  var DEFAULT_PASS_NAME = /^(?:Base|Pass(?: \d+)?)$/;
  /** What a search looks through: name, folder, notes, the passes' own names, the name of every tool (each pass and Top), LUT titles. */
  function haystack(rec) {
    var parts = [rec.name, folderOf(rec), rec.notes || ''];
    LS.look.passesOf(rec).forEach(function (p) {
      var n = p && p.name ? String(p.name) : '';
      if (n && !DEFAULT_PASS_NAME.test(n)) parts.push(n);
    });
    LS.look.allTools(rec).forEach(function (t) {
      parts.push(S.toolName(t));
      var p = t.params || {};
      if (t.type === 'lut') {
        if (p.name) parts.push(String(p.name));
        if (p.lut && typeof p.lut.title === 'string') parts.push(p.lut.title);
      }
    });
    return parts.join('\n').toLowerCase();
  }
  /** True when every word of `q` occurs in the look's name, folder, notes, pass or tool names (case-insensitive). */
  function matches(rec, q) {
    var words = lower(q).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    var hay = haystack(rec);
    return words.every(function (w) { return hay.indexOf(w) >= 0; });
  }
  I.matches = matches;

  // --- Names -------------------------------------------------------------------
  /** Lower-case names of every saved look except `exceptId`, as a set. */
  function namesTaken(exceptId) {
    var t = Object.create(null);
    userLooks.forEach(function (r) { if (r.userLookId !== exceptId) t[lower(r.name)] = true; });
    return t;
  }
  /**
   * Why `name` can't be the name of look `exceptId` ('' when it can): names are unique,
   * case-insensitively. The message names the other look as it is spelled.
   */
  function nameError(name, exceptId) {
    var n = cleanName(name);
    if (!n) return 'Give the look a name.';
    for (var i = 0; i < userLooks.length; i++) {
      var r = userLooks[i];
      if (r.userLookId !== exceptId && lower(r.name) === lower(n)) return 'A saved look is already called “' + r.name + '”.';
    }
    return '';
  }
  // A look name is cut at NAME_MAX characters whenever a look is read (LS.look.normalize, and the
  // name dialogs' maxlength), so a name made here keeps its suffix inside that limit: cut by a
  // reload, "Name copy" or "Name (2)" of a long name would turn back into "Name".
  var NAME_MAX = 120;
  /** `base` + `suffix` in at most NAME_MAX characters: `base` is shortened, never inside a surrogate pair. */
  function withSuffix(base, suffix) {
    var room = NAME_MAX - suffix.length;
    if (base.length > room) base = base.slice(0, /[\ud800-\udbff]/.test(base.charAt(room - 1)) ? room - 1 : room).replace(/\s+$/, '');
    return base + suffix;
  }
  /** `name`, or "Name (2)", "Name (3)"… — the first one `used` (a set of lower-case names) doesn't hold. */
  function numberedName(name, used) {
    if (!used[lower(name)]) return name;
    var base = name.replace(/ \(\d+\)$/, ''), n = 2;
    while (used[lower(withSuffix(base, ' (' + n + ')'))]) n++;
    return withSuffix(base, ' (' + n + ')');
  }
  /** "Name copy", then "Name copy 2", "Name copy 3"… (a copy of a copy counts on). */
  function copyName(name, used) {
    var m = /^(.*) copy(?: \d+)?$/.exec(name);
    var stem = m && m[1] ? m[1] : name;
    var first = withSuffix(stem, ' copy');
    if (!used[lower(first)]) return first;
    var n = 2;
    while (used[lower(withSuffix(stem, ' copy ' + n))]) n++;
    return withSuffix(stem, ' copy ' + n);
  }
  I.nameError = nameError;
  I.numberedName = numberedName;
  I.copyName = copyName;

  // --- Loading and saving the list ---------------------------------------------
  /**
   * Stores the list as it is now, with the entries kept unread. Resolves true when it was
   * stored, false when it is kept for this session only (the browser refuses storage here: from
   * then on nothing is written, so no later write can replace what is stored). Rejects after
   * putting the list back to what is stored, unless a later change is already on its way (its
   * own write settles that).
   */
  function persist() {
    if (loadState !== 'ok') return Promise.reject(notReady());
    if (sessionOnly) return Promise.resolve(false);
    var list = userLooks;
    return UI.host.storage.set(STORE_KEY, list.concat(unreadable)).then(function (stored) {
      if (stored === false) { sessionOnly = true; return false; }
      storedList = list;
      return true;
    }, function (err) {
      if (userLooks === list) userLooks = storedList;
      throw err;
    });
  }
  function whenReady() {
    return loaded.then(function () { if (loadState !== 'ok') throw notReady(); });
  }

  /**
   * Copies an unreadable stored value (its text) to BACKUP_KEY, or to BACKUP_KEY + '.<ms>' when
   * that one already holds something, so no backup is ever overwritten. A key that already holds
   * this very text (an earlier visit kept it and nothing was saved since) is used as it is, so
   * reopening the Studio doesn't copy the same data again and again until storage is full.
   * Resolves the key used (null: this text was copied earlier this session); rejects when the
   * copy didn't reach storage.
   */
  function keepBackup(res) {
    var text = typeof res.raw === 'string' ? res.raw : JSON.stringify(res.value);
    if (backedUp && backedUp.raw === text) return Promise.resolve(null);
    var st = UI.host.storage, stamp = now();
    function free(key, n) {
      return st.read(key).then(function (r) {
        if (r.state === 'ok' && r.value === text) return { key: key, kept: true };
        if (r.state === 'absent' || (r.state === 'ok' && r.value === null)) return { key: key, kept: false };
        if (n > 50) throw new Error('No free backup key.');
        return free(BACKUP_KEY + '.' + (stamp + n), n + 1);
      });
    }
    return free(BACKUP_KEY, 0).then(function (slot) {
      if (slot.kept) { backedUp = { raw: text, key: slot.key }; return slot.key; }
      return st.set(slot.key, text).then(function (stored) {
        if (stored === false) throw new Error('The backup of the unreadable looks could not be stored.');
        backedUp = { raw: text, key: slot.key };
        return slot.key;
      });
    });
  }

  /** Takes in the entries of a stored list: looks this build reads fully become records, the rest is kept. */
  function readEntries(list) {
    var stored = [], keep = [], seen = Object.create(null), newer = 0;
    list.forEach(function (raw) {
      var why = keptWhy(raw), rec = null;
      if (!why) {
        try { rec = fromStored(raw); } catch (e) {
          if (window.console) console.warn('[ChimeraFX] a saved look could not be read; it is kept as it is:', e && e.message);
        }
      }
      if (!rec) {
        keep.push(raw);
        if (why && why !== 'not a look') newer++;
        return;
      }
      if (seen[rec.userLookId]) rec.userLookId = newId();
      seen[rec.userLookId] = true;
      stored.push(rec);
    });
    userLooks = storedList = stored;
    unreadable = keep;
    if (newer && !newerNoted) { newerNoted = true; notes.push({ kind: 'newer', count: newer }); }
  }

  /** Takes in what a read found (seq: the read's number; a newer read wins). May return a promise. */
  function took(res, seq) {
    var state = res && res.state;
    if (state === 'blocked') {
      // The browser refuses storage on this page (Photopea's frame with blocked third-party
      // data, all cookies blocked): looks work for this session and nothing is ever written.
      sessionOnly = true;
      userLooks = storedList = [];
      unreadable = [];
      loadState = 'ok';
      return null;
    }
    var value = state === 'ok' ? res.value : null;
    if (state === 'unreadable' || (value !== null && value !== undefined && !Array.isArray(value))) {
      // Not a list of looks (cut short by a crash, written by something else): it is copied to a
      // backup key before anything can be written over it. If the copy fails, saving stays off.
      return keepBackup(res).then(function (key) {
        if (seq !== readSeq) return;
        userLooks = storedList = [];
        unreadable = [];
        loadState = 'ok';
        if (key) notes.push({ kind: 'backup', key: key });
      });
    }
    readEntries(Array.isArray(value) ? value : []);
    loadState = 'ok';
    return null;
  }

  /**
   * Reads the list (again). Resolves when the read settled; loadState says how it went.
   * quiet: another window changed the list while it is shown, so no "Loading" state in between.
   * In session-only mode nothing is read again: the list in memory is all there is.
   */
  function readList(quiet) {
    if (sessionOnly) { loaded = Promise.resolve(); return loaded; }
    var seq = ++readSeq;
    if (!quiet) { loadState = 'pending'; render(); }
    loaded = UI.host.storage.read(STORE_KEY).then(function (res) {
      return seq === readSeq ? took(res, seq) : null;
    }).then(null, function (err) {
      if (seq !== readSeq) return;
      // What is stored is unknown now: show nothing, write nothing.
      userLooks = storedList = [];
      unreadable = [];
      loadState = 'failed';
      if (window.console) console.warn('[ChimeraFX] My Looks could not be loaded:', err && err.message);
    });
    return loaded;
  }

  I.state = function () { return loadState; };
  /** True when the browser refuses storage here: the looks last until the page closes. */
  I.sessionOnly = function () { return sessionOnly; };
  /** The records themselves, in display order (tests; anything else should use list / getLook). */
  I.records = function () { return userLooks; };
  I.find = find;
  /** The notes the last reads left for the user (and forgets them): [{ kind: 'backup', key } | { kind: 'newer', count }]. */
  I.takeNotes = function () { var n = notes; notes = []; return n; };

  /** The list with record `old` replaced by `rec`, as a new array. */
  function replaced(old, rec) { return userLooks.map(function (r) { return r === old ? rec : r; }); }
  /** A copy of record `rec` with `patch` applied: records are replaced, never edited. */
  function patched(rec, patch) {
    var out = {}, k, own = Object.prototype.hasOwnProperty;
    for (k in rec) if (own.call(rec, k)) out[k] = rec[k];
    for (k in patch) if (own.call(patch, k)) out[k] = patch[k];
    return out;
  }

  /**
   * Saves `look` as a new record at the top, or over opts.replaceId (keeping its place, folder,
   * id and creation time). opts.folder: the folder of a new record. Resolves with the record.
   */
  I.save = function (look, name, opts) {
    opts = opts || {};
    if (loadState !== 'ok') return Promise.reject(notReady());
    var old = opts.replaceId ? find(opts.replaceId) : null;
    var rec = storable(look), t = now();
    rec.name = cleanName(name) || 'Untitled Look';
    rec.category = old ? folderOf(old) : canonicalFolder(migrateFolder(opts.folder));
    rec.userLookId = old ? old.userLookId : newId();
    rec.savedAt = t;
    rec.createdAt = old ? (old.createdAt || old.savedAt || t) : t;
    userLooks = old ? replaced(old, rec) : [rec].concat(userLooks);
    return persist().then(function () { return rec; });
  };

  /** Renames a saved look; rejects a name another saved look has (case-insensitively). Resolves the new record. */
  I.rename = function (id, name) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var why = nameError(name, id);
    if (why) return Promise.reject(new Error(why));
    var next = patched(rec, { name: cleanName(name) });
    userLooks = replaced(rec, next);
    return persist().then(function () { return next; });
  };

  /** Replaces a saved look with `look` (every pass, Top, strength); keeps its name, folder, id and place. */
  I.update = function (id, look) {
    var old = find(id);
    if (!old) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var rec = storable(look);
    rec.name = old.name;
    rec.category = folderOf(old);
    rec.notes = rec.notes || old.notes || '';
    rec.userLookId = old.userLookId;
    rec.savedAt = now();
    rec.createdAt = old.createdAt || old.savedAt || rec.savedAt;
    userLooks = replaced(old, rec);
    return persist().then(function () { return rec; });
  };

  /** Copies a saved look as "<name> copy" (a unique name) at the top, in the same folder. */
  I.duplicate = function (id) {
    var old = find(id);
    if (!old) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var rec = S.clone(old);
    rec.name = copyName(old.name, namesTaken(null));
    rec.userLookId = newId();
    rec.savedAt = rec.createdAt = now();
    userLooks = [rec].concat(userLooks);
    return persist().then(function () { return rec; });
  };

  /** Moves a saved look into `folder` ('' = out of any folder). An existing folder's spelling wins. Resolves the new record. */
  I.move = function (id, folder) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    var next = patched(rec, { category: canonicalFolder(migrateFolder(folder)) });
    userLooks = replaced(rec, next);
    return persist().then(function () { return next; });
  };

  /** Deletes a saved look. */
  I.remove = function (id) {
    var rec = find(id);
    if (!rec) return Promise.reject(gone());
    if (loadState !== 'ok') return Promise.reject(notReady());
    userLooks = userLooks.filter(function (r) { return r !== rec; });
    return persist().then(function () { return true; });
  };

  // --- Files -------------------------------------------------------------------
  /** A look pack of `list` (default: every saved look). */
  function packOf(list) {
    return { format: PACK_FORMAT, version: PACK_VERSION, exportedAt: new Date().toISOString(), looks: (list || userLooks).map(exportable) };
  }
  I.packOf = packOf;
  I.packText = function (list) { return JSON.stringify(packOf(list), null, 2); };

  function isLookData(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x) && (Array.isArray(x.passes) || Array.isArray(x.tools)) && LS.look.isKnownFormat(x.format);
  }
  /** The look format version of `x` (a look in a format this build knows) when it is newer than this build's, else 0. */
  function newerFormat(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x) || !LS.look.isKnownFormat(x.format)) return 0;
    var v = Number(x.version);
    return isFinite(v) && v > LS.look.VERSION ? v : 0;
  }
  /** True for parsed JSON that holds several looks: a look pack or a plain list (what the storage key holds). */
  function isPack(data) {
    return Array.isArray(data) || (!!data && typeof data === 'object' && data.format === PACK_FORMAT);
  }
  function fileLabel(name) { return name ? '“' + name + '”' : 'The file'; }
  I.newerFormat = newerFormat;

  /**
   * The looks in a file's text: a look pack, one look (version 1 or 2, in any format this
   * build reads) or a plain list of looks. Returns { looks: normalized looks (folders kept),
   * skipped: [{ name, reason: 'not a look' | 'unreadable' | 'newer' }], warnings: [text],
   * newer: how many of the looks were made with a newer ChimeraFX (read as far as this build
   * can), newerFormat: the newest such format }. Throws an Error with a message for the user
   * when the text holds none of these.
   */
  function readImport(text, fileName) {
    var data;
    try { data = JSON.parse(String(text)); } catch (e) { throw new Error(fileLabel(fileName) + ' is not a look or a look pack.'); }
    var list, warnings = [];
    if (data && typeof data === 'object' && !Array.isArray(data) && data.format === PACK_FORMAT) {
      var pv = Number(data.version), newerPack = isFinite(pv) && pv > PACK_VERSION;
      if (!Array.isArray(data.looks)) {
        throw new Error(fileLabel(fileName) + (newerPack ? ' was made with a newer ChimeraFX (look pack format ' + pv + '): this version can’t read it.' : ' is a look pack without looks.'));
      }
      if (newerPack) warnings.push('the look pack was made with a newer ChimeraFX (format ' + pv + '): some looks or settings may be missing');
      list = data.looks;
    } else if (Array.isArray(data)) list = data;
    else if (isLookData(data)) list = [data];
    else if (newerFormat(data)) throw new Error(fileLabel(fileName) + ' was made with a newer ChimeraFX (format ' + newerFormat(data) + '): this version can’t read it.');
    else throw new Error(fileLabel(fileName) + ' is not a ChimeraFX look or look pack.');
    var out = { looks: [], skipped: [], warnings: warnings, newer: 0, newerFormat: 0 };
    list.forEach(function (raw, i) {
      var label = raw && typeof raw.name === 'string' && cleanName(raw.name) ? cleanName(raw.name) : 'Look ' + (i + 1);
      var nv = newerFormat(raw);
      if (!isLookData(raw)) { out.skipped.push({ name: label, reason: nv ? 'newer' : 'not a look' }); return; }
      try {
        var res = LS.look.normalize(raw);
        res.warnings.forEach(function (w) { if (out.warnings.indexOf(w) < 0) out.warnings.push(w); });
        out.looks.push(res.look);
        if (nv) { out.newer++; out.newerFormat = Math.max(out.newerFormat, nv); }
      } catch (e) {
        out.skipped.push({ name: label, reason: 'unreadable' });
      }
    });
    return out;
  }
  I.readImport = readImport;

  /**
   * Adds the looks of a file's text to My Looks (without loading any): each gets a new id, a
   * name no other saved look has ("Name (2)"…), its folder ('My Looks' = Unfiled) and built-in
   * LUTs as bare references. Imported looks go to the top, in the file's order. Resolves
   * { added: records, skipped, warnings, renamed, newer, newerFormat }; rejects with an Error
   * for the user (and a failed write leaves My Looks as it was).
   */
  I.importText = function (text, fileName) {
    return whenReady().then(function () {
      var res = readImport(text, fileName);
      var used = namesTaken(null), folders = foldersOf(userLooks), t = now(), added = [], renamed = 0;
      res.looks.forEach(function (normalized) {
        var look = compactLook(normalized);
        var name = cleanName(look.name) || 'Untitled Look';
        look.name = numberedName(name, used);
        if (look.name !== name) renamed++;
        used[lower(look.name)] = true;
        look.category = canonicalFolder(migrateFolder(look.category), folders);
        if (look.category && folders.indexOf(look.category) < 0) folders.push(look.category);
        look.userLookId = newId();
        look.savedAt = t;
        look.createdAt = t;
        added.push(look);
      });
      var result = { added: added, skipped: res.skipped, warnings: res.warnings, renamed: renamed, newer: res.newer, newerFormat: res.newerFormat };
      if (!added.length) return result;
      userLooks = added.concat(userLooks);
      return persist().then(function () { return result; });
    });
  };

  // --- What other modules use ----------------------------------------------------
  /**
   * The saved look `id` BY VALUE: a normalized version 2 look (a fresh copy, without
   * userLookId / savedAt / createdAt), or null. Changing it never changes the saved look.
   */
  P.getLook = function (id) {
    var rec = find(id);
    return rec ? LS.look.normalize(S.clone(rec)).look : null;
  };

  /** The saved looks in display order (newest first): [{ id, name, category, savedAt, text }]. */
  P.list = function () {
    return userLooks.map(function (r) {
      return { id: r.userLookId, name: r.name, category: folderOf(r), savedAt: r.savedAt, text: LS.look.describe(r).text };
    });
  };

  /** True for parsed JSON that holds several looks (a look pack or a plain list of looks): importText adds them to My Looks. */
  P.isPack = isPack;

  /** Reads the list again (the "Try again" button). */
  P.reload = function () { return readList().then(function () { render(); flushNotes(); }); };

  /** The drag payload of a saved look's card, as S.drag holds it. */
  function dragPayload(rec) { return { kind: 'look', lookId: rec.userLookId, name: rec.name, stages: [] }; }
  /** dragstart of a card: the dataTransfer types and S.drag. Returns the payload. */
  function startDrag(rec, ev) {
    var dt = ev && ev.dataTransfer;
    if (dt) {
      try {
        dt.effectAllowed = 'copy';
        dt.setData('text/plain', 'chimerafx-look:' + rec.userLookId);
        dt.setData(DRAG_MIME, rec.userLookId);
      } catch (err) { /* some engines restrict custom types */ }
    }
    var payload = dragPayload(rec);
    S.setDrag(payload);
    return payload;
  }
  function endDrag() { if (S.drag && S.drag.kind === 'look') S.setDrag(null); }
  /**
   * dragover / drop (capture, on the document): a card dropped on a text field (the search
   * above the cards, say) would type its 'text/plain' payload into it, so text fields refuse it.
   */
  function refuseLookDrop(ev) {
    if (!S.drag || S.drag.kind !== 'look' || !D.isTyping(ev.target)) return;
    ev.preventDefault();
    if (ev.type === 'dragover' && ev.dataTransfer) { try { ev.dataTransfer.dropEffect = 'none'; } catch (err) { /* ignore */ } }
  }
  I.dragPayload = dragPayload;
  I.startDrag = startDrag;
  I.endDrag = endDrag;
  I.refuseLookDrop = refuseLookDrop;

  // ===========================================================================
  // Thumbnails
  // ===========================================================================
  var root, searchEl, folderSel, saveBtn, menuBtn, scrollEl, gridEl, countEl, noticeEl = null, emptySaveBtn = null;
  var query = '';
  var filter = ALL;
  var wantFocus = null;              // card to focus after the next render (a deleted one's neighbour, a new look)
  var items = Object.create(null);   // card key -> { key, hash, el, canvas, thumb, entry, visible }
  var queue = [];
  var cache = Object.create(null);   // imageId|look hash -> { width, height, data } | { error }
  var cacheKeys = [];
  var CACHE_MAX = 400;
  var observer = null;
  var pumpId = null, waitTimer = null;

  function cacheGet(k) { return cache[k]; }
  function cacheSet(k, v) {
    if (!(k in cache)) cacheKeys.push(k);
    cache[k] = v;
    while (cacheKeys.length > CACHE_MAX) delete cache[cacheKeys.shift()];
  }

  function paint(it, res) {
    var R = UI.renderer;
    if (!res || res.error || !res.data) {
      it.thumb.classList.remove('is-pending');
      it.thumb.classList.add('is-error');
      it.thumb.setAttribute('title', 'Preview failed' + (res && res.error && res.error.message ? ': ' + res.error.message : ''));
      return;
    }
    var c = it.canvas;
    if (c.width !== res.width || c.height !== res.height) { c.width = res.width; c.height = res.height; }
    var id = R.makeImageData(res.width, res.height);
    id.data.set(res.data);
    c.getContext('2d').putImageData(id, 0, 0);
    it.thumb.classList.remove('is-pending');
    it.thumb.classList.remove('is-error');
  }

  function paintOriginal(it) {
    var o = UI.renderer.thumbOriginal();
    if (!o) return;
    paint(it, o);
    it.thumb.classList.add('is-pending');
  }

  function renderThumb(it) {
    var R = UI.renderer;
    var k = R.imageId + '|' + it.hash;
    var res = cacheGet(k);
    if (!res) {
      try {
        res = R.renderThumb(it.entry.look);
      } catch (err) {
        if (window.console) console.warn('[ChimeraFX] thumbnail for "' + it.entry.name + '" failed:', err);
        res = { error: err };
      }
      if (res) cacheSet(k, res);
    }
    paint(it, res);
  }

  function want(key) {
    if (queue.indexOf(key) < 0) queue.push(key);
    schedule();
  }

  function schedule() {
    if (pumpId !== null || waitTimer !== null || !queue.length) return;
    pumpId = D.idle(pump, 300);
  }

  function pump(deadline) {
    pumpId = null;
    var R = UI.renderer;
    if (!R || !R.thumb) return;
    if (R.isBusy()) {
      waitTimer = setTimeout(function () { waitTimer = null; schedule(); }, 220);
      return;
    }
    var start = D.now();
    while (queue.length) {
      var key = queue.shift();
      var it = items[key];
      if (!it || !document.body.contains(it.el)) continue;
      if (!it.visible && observer) continue;
      renderThumb(it);
      var left = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 0;
      if (D.now() - start > 14 || (deadline && !deadline.didTimeout && left < 4)) break;
    }
    if (queue.length) schedule();
  }

  function onIntersect(list) {
    list.forEach(function (en) {
      var key = en.target.getAttribute('data-key');
      var it = items[key];
      if (!it) return;
      it.visible = en.isIntersecting;
      if (en.isIntersecting && it.thumb.classList.contains('is-pending')) want(key);
    });
  }

  // ===========================================================================
  // Actions (the UI around the data layer)
  // ===========================================================================
  function isCurrent(id) { return !!(S.look && S.look.userLookId && S.look.userLookId === id); }

  /** "Couldn’t save “X”: browser storage is full. …" — what didn't happen and why. */
  function failText(verb, name, err) {
    var what = 'Couldn’t ' + verb + (name ? ' “' + name + '”' : '');
    if (err && err.quota) return what + ': browser storage is full. Looks with a loaded .cube LUT are large — keep them as files with Export look….';
    return what + ': ' + errText(err);
  }
  I.failText = failText;
  /** The rejection handler of a My Looks change: the list is back to what is stored (persist); show it and say why. */
  function failed(verb, name) {
    return function (err) {
      render();
      D.toast(failText(verb, name, err), { kind: 'error' });
    };
  }
  /** A change's toast: in session-only mode it says the look is kept for this session only. */
  function kept(text) {
    if (sessionOnly) D.toast(text + ' for this session', { kind: 'warn' });
    else D.toast(text, { kind: 'ok' });
  }

  /** Loads a saved look into the editor (one undo step). */
  function loadLook(id) {
    var rec = find(id);
    if (!rec) return false;
    var look = S.clone(rec);
    delete look.savedAt; delete look.createdAt;
    var warnings = S.setLook(look, { label: 'Load “' + rec.name + '”' }); // keeps userLookId
    if (warnings && warnings.length) D.toast(warnings.join(' · '), { kind: 'warn' });
    markCurrent();
    return true;
  }
  /** Loads saved look `id` into the editor, as a click on its card does (one undo step). Returns false when it is gone. */
  P.load = loadLook;

  function markCurrent() {
    Object.keys(items).forEach(function (k) {
      var it = items[k];
      var on = isCurrent(it.entry.id);
      it.el.classList.toggle('is-current', on);
      it.el.setAttribute('aria-current', on ? 'true' : 'false');
    });
  }

  /**
   * Stacks a saved look on top of the current look's passes, by value: UI.passes.stackLook (all
   * or nothing, one undo step, the same toast as the pass panel's "+" menu and drops).
   */
  function stack(id) {
    if (UI.passes && typeof UI.passes.stackLook === 'function') UI.passes.stackLook(id);
  }

  /** A name dialog that keeps itself open while `validate(name)` returns a message. Resolves the name or null. */
  function askName(o) {
    var input = h('input', { class: 'field', type: 'text', value: o.value || '', placeholder: o.placeholder || '', spellcheck: 'false', maxlength: '120' });
    var err = h('p', { class: 'presets-name-error', role: 'alert', hidden: true });
    function check() {
      var v = cleanName(input.value);
      var msg = !v ? '' : (o.validate ? o.validate(v) : '');
      if (!v || msg) {
        err.textContent = msg;
        err.hidden = !msg;
        input.focus();
        if (msg) input.select();
        return undefined;
      }
      return v;
    }
    var m = D.modal({
      title: o.title,
      body: [h('label', { class: 'modal-field' }, h('span', { class: 'modal-label' }, o.label || 'Name'), input), err],
      buttons: [{ label: 'Cancel', value: null }, { label: o.okLabel || 'OK', primary: true, value: check }]
    });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var v = check();
      if (v !== undefined) m.close(v);
    });
    input.addEventListener('input', function () { err.hidden = true; });
    // Right away (the dialog focuses its field after a short delay): F2 then typing goes into the field.
    input.focus();
    input.select();
    return m.promise;
  }

  function renameUser(id) {
    var rec = find(id);
    if (!rec) return;
    askName({ title: 'Rename look', label: 'Name', value: rec.name, okLabel: 'Rename', validate: function (v) { return nameError(v, id); } }).then(function (name) {
      if (!name || name === rec.name) return;
      I.rename(id, name).then(function (r) {
        if (isCurrent(id)) S.renameLook(r.name);
        render();
      }, failed('rename', rec.name));
    });
  }

  /**
   * Replaces saved look `id` with the current look, after a confirm. Like Save, never with an
   * empty look: refused (Save's toast) before the question and again after it, since the look
   * can change while the question is open. The card menu item is off then too (openMenu).
   */
  function updateUser(id) {
    var rec = find(id);
    if (!rec || refuseEmpty()) return;
    D.confirm({ title: 'Update “' + rec.name + '”?', text: 'Replace this saved look with the current look: every pass, the Top group and the strength.', okLabel: 'Update' }).then(function (ok) {
      if (!ok || refuseEmpty()) return;
      I.update(id, S.look).then(function (r) {
        // Like Save: the current look is that saved look now (its name, its card).
        if (S.look.name !== r.name) S.renameLook(r.name);
        S.look.userLookId = r.userLookId;
        render();
        reveal(r.userLookId, true);
        kept('Updated “' + r.name + '”');
      }, failed('update', rec.name));
    });
  }

  function duplicateUser(id) {
    var rec = find(id);
    if (!rec) return;
    I.duplicate(id).then(function (r) {
      render();
      reveal(r.userLookId, true);
      kept('Duplicated as “' + r.name + '”');
    }, failed('duplicate', rec.name));
  }

  function moveTo(id, folder) {
    var rec = find(id);
    if (!rec) return;
    I.move(id, folder).then(function (r) {
      render();
      reveal(r.userLookId, true);
      D.toast(r.category ? 'Moved “' + r.name + '” to “' + r.category + '”' : 'Removed “' + r.name + '” from its folder', { kind: 'ok' });
    }, failed('move', rec.name));
  }

  function newFolder(id) {
    askName({
      title: 'Move to a new folder', label: 'Folder name', okLabel: 'Move',
      validate: function (v) { return lower(v) === lower(LEGACY_FOLDER) ? '“' + LEGACY_FOLDER + '” is the name of the whole panel. Pick another name.' : ''; }
    }).then(function (name) { if (name) moveTo(id, name); });
  }

  /** The "Move to folder…" choices: every folder (one of many: radio items, the look's own checked), New folder…, Remove from folder. */
  function folderMenuItems(id) {
    var rec = find(id);
    if (!rec) return null;
    var cur = folderOf(rec);
    var items = [{ header: 'Move “' + rec.name + '” to' }];
    foldersOf(userLooks).forEach(function (f) {
      items.push({ label: f, radio: true, checked: f === cur, onSelect: function () { if (f !== cur) moveTo(id, f); } });
    });
    if (items.length > 1) items.push({ separator: true });
    items.push({ label: 'New folder…', icon: 'plus', onSelect: function () { newFolder(id); } });
    items.push({ label: 'Remove from folder', icon: 'close', disabled: !cur, onSelect: function () { moveTo(id, ''); } });
    return items;
  }
  I.folderMenuItems = folderMenuItems;
  function folderMenu(id, anchor) {
    var items = folderMenuItems(id);
    if (items) D.menu(anchor, items);
  }

  function exportUser(id) {
    var rec = find(id);
    if (!rec) return;
    var text;
    try { text = LS.look.stringify(exportable(rec)); } catch (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); return; }
    UI.host.saveFile({ name: D.slug(rec.name, 'look') + LS.look.FILE_EXT, text: text, mime: 'application/json' })
      .then(function (ok) { if (ok) D.toast('Exported “' + rec.name + '”', { kind: 'ok' }); },
        function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
  }

  function deleteUser(id) {
    var rec = find(id);
    if (!rec) return;
    var next = neighbourId(id);
    D.confirm({ title: 'Delete “' + rec.name + '”?', text: 'This removes the look from My Looks. It can’t be undone.', okLabel: 'Delete', danger: true }).then(function (ok) {
      if (!ok) return;
      I.remove(id).then(function () {
        if (S.look && S.look.userLookId === id) delete S.look.userLookId;
        wantFocus = next;
        render();
      }, failed('delete', rec.name));
    });
  }

  function openMenu(id, anchor) {
    var rec = find(id);
    if (!rec) return;
    D.menu(anchor, [
      { label: 'Load', icon: 'check', onSelect: function () { loadLook(id); } },
      typeof S.addLookAsPass === 'function'
        ? { label: 'Stack on current look', icon: 'top', title: 'Add it on top of the current look’s passes, at half its strength', onSelect: function () { stack(id); } }
        : null,
      { separator: true },
      { label: 'Rename…', icon: 'edit', hint: 'F2', onSelect: function () { renameUser(id); } },
      { label: 'Update with current look', icon: 'save', disabled: !hasTools(), title: hasTools() ? null : 'Add a tool first', onSelect: function () { updateUser(id); } },
      { label: 'Duplicate', icon: 'duplicate', onSelect: function () { duplicateUser(id); } },
      { label: 'Move to folder…', icon: 'folder', onSelect: function () { folderMenu(id, anchor); } },
      { label: 'Export look…', icon: 'export', onSelect: function () { exportUser(id); } },
      { separator: true },
      { label: 'Delete…', icon: 'trash', hint: DEL_KEY, danger: true, onSelect: function () { deleteUser(id); } }
    ]);
  }

  /** The folder a new saved look goes to: the one being shown ('' for All looks and Unfiled). */
  function shownFolder() { return filter.indexOf(FOLDER) === 0 ? filter.slice(FOLDER.length) : ''; }
  function inFilter(rec) {
    if (filter === ALL) return true;
    if (filter === UNFILED) return !folderOf(rec);
    return folderOf(rec) === shownFolder();
  }
  /** Shows "All looks" and drops the search when either would hide `ids`. */
  function showAll(ids) {
    var hidden = ids.some(function (id) { var r = find(id); return r && (!inFilter(r) || !matches(r, query)); });
    if (!hidden) return;
    filter = ALL;
    if (query) setQuery('');
  }

  /**
   * Saves the current look into My Looks (asks for a name). Resolves the record, or null. An
   * empty look is not saved, whichever way this is reached (Save look, ⌘S, the Look menu): the
   * same rule that turns the buttons off (saveState).
   */
  P.saveCurrent = function () {
    if (loadState === 'failed') {
      D.toast(notReady().message, { kind: 'error' });
      return Promise.resolve(null);
    }
    if (refuseEmpty()) return Promise.resolve(null);
    return D.prompt({ title: 'Save to My Looks', label: 'Name', value: S.look.name, okLabel: 'Save' }).then(function (name) {
      if (!name) return null;
      return loaded.then(function () { return cleanName(name); });
    }).then(function (name) {
      if (!name) return null;
      if (loadState !== 'ok') { D.toast(notReady().message, { kind: 'error' }); return null; }
      var existing = userLooks.filter(function (u) { return lower(u.name) === lower(name); })[0];
      var ask = existing
        ? D.confirm({ title: 'Replace “' + existing.name + '”?', text: 'A look with this name already exists in My Looks.', okLabel: 'Replace' })
        : Promise.resolve(true);
      return ask.then(function (ok) {
        if (!ok) return null;
        var name0 = existing ? existing.name : name;
        return I.save(S.look, name, { replaceId: existing ? existing.userLookId : null, folder: shownFolder() }).then(function (rec) {
          if (S.look.name !== rec.name) S.renameLook(rec.name);
          S.look.userLookId = rec.userLookId;
          showAll([rec.userLookId]);
          wantFocus = rec.userLookId;
          render();
          reveal(rec.userLookId, true);
          if (sessionOnly) D.toast('Saved “' + rec.name + '” for this session', { kind: 'warn' });
          else D.toast('Saved “' + rec.name + '” to My Looks', { kind: 'ok' });
          return rec;
        }, function (err) { failed('save', name0)(err); return null; });
      });
    });
  };

  /** Imports the looks of a file's text into My Looks (toasts the outcome). Resolves the import result, or null. */
  P.importText = function (text, fileName) {
    return I.importText(text, fileName).then(function (res) {
      var ids = res.added.map(function (r) { return r.userLookId; });
      if (ids.length) { showAll(ids); wantFocus = ids[0]; }
      render();
      ids.forEach(function (id, i) { reveal(id, true, i > 0); });
      var clean = res.added.length && !res.skipped.length && !res.warnings.length && !res.newer;
      var msg = importMessage(res) + (sessionOnly && res.added.length ? ' · kept for this session' : '');
      D.toast(msg, { kind: clean && !sessionOnly ? 'ok' : 'warn' });
      return res;
    }, function (err) {
      render();
      D.toast(err && err.quota ? failText('import', fileName, err) : errText(err), { kind: 'error' });
      return null;
    });
  };

  var REASONS = { 'not a look': ['not a look', 'not looks'], unreadable: ['unreadable', 'unreadable'], newer: ['made with a newer ChimeraFX', 'made with a newer ChimeraFX'] };
  /** "Imported 3 looks · 1 made with a newer ChimeraFX: … · 1 renamed · 2 skipped (not looks)" */
  function importMessage(res) {
    var n = res.added.length, parts = [];
    parts.push(n === 1 ? 'Imported “' + res.added[0].name + '”' : (n ? 'Imported ' + n + ' looks' : 'No looks imported'));
    if (res.newer) {
      parts.push(n === 1 ? 'made with a newer ChimeraFX (format ' + res.newerFormat + '): some settings may be missing'
        : res.newer + ' made with a newer ChimeraFX: some settings may be missing');
    }
    if (res.renamed) parts.push(res.renamed + ' renamed (the name was taken)');
    if (res.skipped.length) {
      var why = {};
      res.skipped.forEach(function (s) { why[s.reason] = (why[s.reason] || 0) + 1; });
      var kinds = Object.keys(why);
      parts.push(res.skipped.length + ' skipped (' + kinds.map(function (r) {
        var words = REASONS[r] || [r, r];
        return (kinds.length > 1 ? why[r] + ' ' : '') + words[why[r] > 1 ? 1 : 0];
      }).join(', ') + ')');
    }
    if (res.warnings.length) parts.push(res.warnings.slice(0, 2).join('; ') + (res.warnings.length > 2 ? '…' : ''));
    return parts.join(' · ');
  }
  I.importMessage = importMessage;

  function importLooks() {
    // Synchronously inside the click, so the browser's file chooser keeps the user gesture.
    UI.host.openFile({ accept: [PACK_EXT, LS.look.FILE_EXT].concat(LS.look.LEGACY_FILE_EXTS, ['.json']) }).then(function (f) {
      if (f) P.importText(f.text || '', f.name);
    }, function (err) { D.toast('Could not open the file: ' + errText(err), { kind: 'error' }); });
  }

  function exportAll() {
    var n = userLooks.length;
    if (!n) return;
    var text;
    try { text = I.packText(); } catch (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); return; }
    UI.host.saveFile({ name: PACK_NAME, text: text, mime: 'application/json' }).then(function (ok) {
      if (ok) D.toast('Exported ' + n + (n === 1 ? ' look' : ' looks') + ' as “' + PACK_NAME + '”', { kind: 'ok' });
    }, function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
  }

  function openPanelMenu() {
    var ok = loadState === 'ok';
    D.menu(menuBtn, [
      { label: 'Import looks…', icon: 'import', disabled: !ok, title: 'Add the looks of a look pack (' + PACK_EXT + ') or a look file to My Looks', onSelect: importLooks },
      { label: 'Export all looks…', icon: 'export', disabled: !ok || !userLooks.length, title: 'Save every look in My Looks as one look pack (' + PACK_EXT + ')', onSelect: exportAll }
    ], { align: 'right' });
  }

  // ===========================================================================
  // Rendering
  // ===========================================================================
  function entry(rec) {
    var hash = lookHash(rec);
    return { key: 'u:' + rec.userLookId + ':' + hash, hash: hash, id: rec.userLookId, name: rec.name, notes: rec.notes || '', look: rec };
  }

  function cards() { return gridEl ? D.$$('.preset', gridEl) : []; }
  function cardEl(id) {
    var all = cards();
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-id') === id) return all[i];
    return null;
  }
  function neighbourId(id) {
    var all = cards(), el = cardEl(id), i = all.indexOf(el);
    var n = i < 0 ? null : (all[i + 1] || all[i - 1] || null);
    return n ? n.getAttribute('data-id') : null;
  }

  /** Scrolls a card into view (clear of the sticky folder heads); flash: the "just saved" glow. */
  function reveal(id, flash, noScroll) {
    var el = cardEl(id);
    if (!el) return;
    if (!noScroll && scrollEl) {
      var sr = scrollEl.getBoundingClientRect(), r = el.getBoundingClientRect();
      var head = D.$('.preset-section-head', scrollEl), top = sr.top + (head ? head.offsetHeight : 0) + 6;
      if (r.top < top) scrollEl.scrollTop -= Math.ceil(top - r.top);
      else if (r.bottom > sr.bottom - 6) scrollEl.scrollTop += Math.ceil(r.bottom - sr.bottom + 6);
    }
    if (flash) {
      el.classList.remove('is-new');
      void el.offsetWidth; // restart the animation
      el.classList.add('is-new');
      setTimeout(function () { el.classList.remove('is-new'); }, 1600);
    }
  }

  /** Arrow keys between cards: left/right in reading order, up/down to the nearest card of the next row. */
  function moveFocus(el, key) {
    var all = cards(), i = all.indexOf(el), t = null;
    if (i < 0) return;
    if (key === 'ArrowRight') t = all[i + 1];
    else if (key === 'ArrowLeft') t = all[i - 1];
    else if (key === 'Home') t = all[0];
    else if (key === 'End') t = all[all.length - 1];
    else {
      var down = key === 'ArrowDown', r = el.getBoundingClientRect(), cx = r.left + r.width / 2, bestTop = 0, bestDx = 0;
      all.forEach(function (c) {
        var cr = c.getBoundingClientRect();
        if (down ? cr.top <= r.top + 2 : cr.top >= r.top - 2) return;
        var dx = Math.abs(cr.left + cr.width / 2 - cx);
        if (!t || (down ? cr.top < bestTop - 2 : cr.top > bestTop + 2) || (Math.abs(cr.top - bestTop) <= 2 && dx < bestDx)) {
          t = c; bestTop = cr.top; bestDx = dx;
        }
      });
      if (!t && !down && searchEl) { searchEl.focus(); return; }
    }
    if (t) { t.focus(); reveal(t.getAttribute('data-id')); }
  }

  /** A card's meta line: "3 passes" for a stacked look ('' for one pass; the tools are counted in cardTitle). */
  function cardMeta(rec) {
    var n = LS.look.passesOf(rec).length;
    return n > 1 ? n + ' passes' : '';
  }
  /** A card's tooltip: name · "3 passes · 7 tools", the notes, what a click, a drop and a right-click do. */
  function cardTitle(rec) {
    return rec.name + ' · ' + LS.look.describe(rec).text + (rec.notes ? '\n' + rec.notes : '') +
      '\nClick (or drop on the image) to load · drag onto the passes to stack it · right-click for more';
  }
  /** A click on a card: loads it, except the second click of a double-click (one load, one undo step). */
  function cardClick(id, ev) {
    if (ev && ev.detail > 1) return false;
    return loadLook(id);
  }
  I.cardMeta = cardMeta;
  I.cardTitle = cardTitle;
  I.cardClick = cardClick;

  function itemEl(e) {
    var size = UI.renderer && UI.renderer.thumbSize();
    var canvas = h('canvas', { class: 'thumb-canvas', width: size ? size.width : 16, height: size ? size.height : 9 });
    var thumb = h('div', { class: ['preset-thumb', 'is-pending', !size && 'no-image'] }, canvas);
    var more = h('button', { type: 'button', class: 'preset-more', title: 'More', 'aria-label': 'More actions for ' + e.name, 'aria-haspopup': 'menu', tabindex: '-1' }, D.icon('more', 14));
    var meta = cardMeta(e.look);
    var current = isCurrent(e.id);
    var el = h('div', {
      class: ['preset', 'is-user', current && 'is-current'],
      role: 'button', tabindex: '0', draggable: 'true', 'data-key': e.key, 'data-id': e.id, 'aria-current': current ? 'true' : 'false',
      title: cardTitle(e.look)
    }, thumb, h('div', { class: 'preset-name' }, e.name), meta ? h('div', { class: 'preset-meta' }, meta) : null, more);
    var it = { key: e.key, hash: e.hash, el: el, canvas: canvas, thumb: thumb, entry: e, visible: !observer };
    items[e.key] = it;
    el.addEventListener('click', function (ev) {
      if (more.contains(ev.target)) return;
      cardClick(e.id, ev);
    });
    el.addEventListener('contextmenu', function (ev) { ev.preventDefault(); openMenu(e.id, { x: ev.clientX, y: ev.clientY }); });
    el.addEventListener('keydown', function (ev) {
      // The card's keys also work while its "…" button has focus (a click leaves it there),
      // except Enter / Space, which press that button.
      var onMore = ev.target === more;
      if ((ev.target !== el && !onMore) || ev.altKey || ev.ctrlKey || D.modalOpen()) return;
      var k = ev.key;
      if (k === 'Enter' || k === ' ') { if (onMore) return; ev.preventDefault(); if (!ev.repeat) loadLook(e.id); }
      else if (k === 'ContextMenu' || (ev.shiftKey && k === 'F10')) { ev.preventDefault(); openMenu(e.id, el); }
      else if (k === 'F2') { ev.preventDefault(); renameUser(e.id); }
      else if (k === 'Delete' || k === 'Backspace') {
        // Not the chain's Delete: that one removes the selected tool.
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) deleteUser(e.id);
      } else if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
        ev.preventDefault();
        moveFocus(el, k);
      }
    });
    el.addEventListener('dragstart', function (ev) {
      var rec = find(e.id);
      if (!rec) { ev.preventDefault(); return; }
      startDrag(rec, ev);
      // After the browser has captured the drag image, so the ghost isn't drawn faded.
      setTimeout(function () { if (S.drag && S.drag.kind === 'look') el.classList.add('is-drag-source'); }, 0);
    });
    el.addEventListener('dragend', function () {
      el.classList.remove('is-drag-source');
      endDrag();
    });
    more.addEventListener('click', function (ev) {
      ev.stopPropagation();
      // The menu gives focus back to the card, so Delete or F2 afterwards act on this look.
      el.focus({ preventScroll: true });
      openMenu(e.id, more);
    });
    if (size) {
      var cached = cacheGet(UI.renderer.imageId + '|' + e.hash);
      if (cached) paint(it, cached); else paintOriginal(it);
    }
    return el;
  }

  function gridOf(list) { return h('div', { class: 'preset-grid' }, list.map(function (r) { return itemEl(entry(r)); })); }

  function sectionEl(g) {
    var title = g.folder || 'Unfiled';
    return h('section', { class: ['preset-section', !g.folder && 'is-unfiled'], 'aria-label': title },
      h('div', { class: 'preset-section-head' },
        h('span', { class: 'preset-section-name' }, title),
        h('span', { class: 'preset-section-count' }, String(g.looks.length))),
      gridOf(g.looks));
  }

  function loadingEl() {
    return h('div', { class: 'presets-state', role: 'status' },
      h('span', { class: 'presets-state-icon is-spinning' }, D.icon('spinner', 16)),
      h('p', null, 'Loading your saved looks…'));
  }

  function failedEl() {
    var retry = h('button', { type: 'button', class: 'btn btn-sm presets-retry' }, D.icon('reset', 14), h('span', null, 'Try again'));
    retry.addEventListener('click', function () {
      retry.disabled = true;
      P.reload().then(function () {
        var again = D.$('.presets-retry', gridEl);
        if (again) again.focus(); else if (searchEl) searchEl.focus();
      });
    });
    return h('div', { class: 'presets-state is-failed', role: 'alert' },
      h('span', { class: 'presets-state-icon' }, D.icon('warn', 16)),
      h('p', null, 'Your saved looks couldn’t be loaded. Saving is off so nothing gets overwritten.'),
      retry);
  }

  /** True when the current look has a tool in some pass or in Top (an empty look is not saved). */
  function hasTools() { return !!(S.look && LS.look.allTools(S.look).length); }
  /**
   * Save and Update (and the Look menu's Export look… and Export .cube, UI.app): says why an
   * empty look isn't saved or exported and returns true; false when it has a tool.
   */
  function refuseEmpty() {
    if (hasTools()) return false;
    D.toast('Add a tool first: the current look is empty.', { kind: 'info' });
    return true;
  }
  P.refuseEmpty = refuseEmpty;
  /**
   * The state of Save look (top) and of the first-run card's "Save current look", one rule for
   * both: off while the list is loading or couldn't be loaded, and while the look has no tools
   * (in any pass or in Top). { disabled, title }.
   */
  function saveState() {
    if (loadState === 'failed') return { disabled: true, title: 'Saving is off: your saved looks couldn’t be loaded' };
    if (loadState === 'pending') return { disabled: true, title: 'Your saved looks are still loading…' };
    if (!hasTools()) return { disabled: true, title: 'Add a tool first' };
    return { disabled: false, title: 'Save the current look to My Looks (' + SAVE_KEY + ')' };
  }
  I.saveState = saveState;
  function refreshSave() {
    var st = saveState();
    [saveBtn, emptySaveBtn].forEach(function (b) {
      if (!b) return;
      b.disabled = st.disabled;
      b.title = st.title;
    });
  }

  /** The first-run card: how to save a look, what saved looks do. */
  function emptyEl() {
    emptySaveBtn = h('button', { type: 'button', class: 'btn btn-sm' }, D.icon('save', 14), h('span', null, 'Save current look'));
    var importBtn = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, D.icon('import', 14), h('span', null, 'Import looks…'));
    emptySaveBtn.addEventListener('click', function () { P.saveCurrent(); });
    importBtn.addEventListener('click', importLooks);
    return h('div', { class: 'presets-empty' },
      h('span', { class: 'presets-empty-mark', html: D.markSvg({ dim: true, className: 'presets-empty-svg' }) }),
      h('div', { class: 'presets-empty-title' }, 'No saved looks yet'),
      h('ol', { class: 'presets-steps' },
        h('li', null, 'Add tools from the Tools panel.'),
        h('li', null, 'Tune them in Controls.'),
        h('li', null, 'Click Save look or press ' + SAVE_KEY + '.')),
      h('p', { class: 'presets-tip' }, 'Saved looks preview on your image. Click one to load it, or drag it onto the passes to stack it.'),
      h('div', { class: 'presets-empty-actions' }, emptySaveBtn, importBtn));
  }

  function noHitsEl(q) {
    var clear = h('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'Clear search');
    clear.addEventListener('click', function () { setQuery(''); render(); if (searchEl) searchEl.focus(); });
    var where = filter === ALL ? '' : (filter === UNFILED ? ' in Unfiled' : ' in “' + shownFolder() + '”');
    return h('div', { class: 'panel-empty presets-nohits' }, h('p', null, 'No saved looks' + where + ' match “' + q + '”.'), clear);
  }

  /** The folder select: shown once a folder exists ("All looks (N)", folders A-Z, "Unfiled (n)"). */
  function fillFolders() {
    var folders = foldersOf(userLooks);
    if (filter !== ALL && !userLooks.some(inFilter)) filter = ALL; // the folder being shown is gone
    root.classList.toggle('has-folders', folders.length > 0);
    folderSel.hidden = !folders.length;
    D.empty(folderSel);
    if (!folders.length) return;
    var counts = Object.create(null), unfiled = 0;
    userLooks.forEach(function (r) { var f = folderOf(r); if (f) counts[f] = (counts[f] || 0) + 1; else unfiled++; });
    folderSel.appendChild(h('option', { value: ALL }, 'All looks (' + userLooks.length + ')'));
    folders.forEach(function (f) { folderSel.appendChild(h('option', { value: FOLDER + f }, f + ' (' + counts[f] + ')')); });
    if (unfiled) folderSel.appendChild(h('option', { value: UNFILED }, 'Unfiled (' + unfiled + ')'));
    folderSel.value = filter;
  }

  function countText(shown, total) {
    if (loadState !== 'ok' || !total) return '';
    var noun = total === 1 ? ' saved look' : ' saved looks';
    return shown === total ? total + noun : shown + ' of ' + total + noun;
  }

  function render() {
    if (!root) return;
    var act = document.activeElement;
    var inList = !!(act && act !== document.body && act.classList && gridEl.contains(act));
    var focusId = inList && act.classList.contains('preset') ? act.getAttribute('data-id') : null;
    if (observer) observer.disconnect();
    items = Object.create(null);
    queue = [];
    emptySaveBtn = null;
    D.empty(gridEl);
    fillFolders();
    var total = userLooks.length, q = query.trim();
    var shown = userLooks.filter(function (r) { return inFilter(r) && matches(r, q); });
    if (loadState === 'pending' && !total) gridEl.appendChild(loadingEl());
    else if (loadState === 'failed') gridEl.appendChild(failedEl());
    else if (!total) gridEl.appendChild(emptyEl());
    else if (!shown.length) gridEl.appendChild(noHitsEl(q));
    else if (filter === ALL && foldersOf(userLooks).length) groupsOf(shown).forEach(function (g) { gridEl.appendChild(sectionEl(g)); });
    else gridEl.appendChild(gridOf(shown));
    root.classList.toggle('is-empty', loadState === 'ok' && !total);
    noticeEl.hidden = !sessionOnly;
    refreshSave();
    countEl.textContent = countText(shown.length, total);
    // Keyboard focus stays on the same look; it moves to the neighbour of a deleted one, or to
    // the look just saved or imported when the button that had it (the first-run card's) is gone.
    var keep = (focusId ? cardEl(focusId) : null) || (inList && wantFocus ? cardEl(wantFocus) : null);
    wantFocus = null;
    if (keep) keep.focus({ preventScroll: true });
    // Thumbnails for whatever is (or becomes) visible.
    Object.keys(items).forEach(function (k) {
      var it = items[k];
      if (observer) observer.observe(it.el);
      else if (it.thumb.classList.contains('is-pending')) want(k);
    });
  }
  P.render = render;

  function setQuery(v) {
    query = v;
    if (searchEl && searchEl.value !== v) searchEl.value = v;
    if (root) root.classList.toggle('has-query', !!v);
  }

  /** Tells the user what reading the list found (each once): a backup of unreadable data, looks from a newer build. */
  function flushNotes() {
    I.takeNotes().forEach(function (n) {
      var text = n.kind === 'backup'
        ? 'Your saved looks couldn’t be read, so My Looks starts empty. The old data was kept as a backup (' + n.key + ').'
        : (n.count === 1
          ? '1 saved look was made with a newer ChimeraFX. It’s kept, but this version can’t show it.'
          : n.count + ' saved looks were made with a newer ChimeraFX. They’re kept, but this version can’t show them.');
      // A toast that can't be shown (no page yet) must not make reading the list fail.
      try { D.toast(text, n.kind === 'backup' ? { kind: 'warn', sticky: true } : { kind: 'info', timeout: 9000 }); } catch (e) {
        if (window.console) console.warn('[ChimeraFX] ' + text);
      }
    });
  }

  /**
   * 'storage' event: another window of this origin (a second tab, Photopea open twice) changed
   * the list, so it is read again, quietly: the folder, the search, the scroll position and the
   * current look's highlight stay. Not in session-only mode (nothing is read again) or Photoshop.
   */
  function onStorage(e) {
    if (!e || (e.key !== STORE_KEY && e.key !== null) || sessionOnly || UI.host.kind === 'photoshop' || loadState === 'pending') return null;
    var top = scrollEl ? scrollEl.scrollTop : 0;
    return readList(true).then(function () {
      render();
      if (scrollEl) scrollEl.scrollTop = top;
      flushNotes();
    });
  }
  I.onStorage = onStorage;

  var SESSION_NOTICE = 'This browser doesn’t let ChimeraFX keep data here, so saved looks last until you close it. Use … › Export all looks… to keep them.';
  I.SESSION_NOTICE = SESSION_NOTICE;

  P.init = function (container) {
    root = container;
    searchEl = h('input', { type: 'search', class: 'field search-field', placeholder: 'Search my looks', 'aria-label': 'Search my looks', spellcheck: 'false', autocomplete: 'off' });
    var clear = h('button', { type: 'button', class: 'search-clear', title: 'Clear search', 'aria-label': 'Clear search' }, D.icon('close', 12));
    menuBtn = h('button', { type: 'button', class: 'icon-btn presets-menu-btn', title: 'Import or export looks', 'aria-label': 'More My Looks actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, D.icon('more', 16));
    folderSel = h('select', { class: 'field cat-select presets-folder', 'aria-label': 'Show folder', title: 'Show one folder', hidden: true });
    saveBtn = h('button', { type: 'button', class: 'btn btn-sm presets-save', title: 'Save the current look to My Looks (' + SAVE_KEY + ')' }, D.icon('save', 14), h('span', null, 'Save look'));
    countEl = h('span', { class: 'presets-count' });
    gridEl = h('div', { class: 'presets-list' });
    scrollEl = h('div', { class: 'presets-scroll' }, gridEl);
    // Session-only mode (the browser refuses storage here): a standing notice under the top bar.
    noticeEl = h('div', { class: 'presets-notice', role: 'status', hidden: true },
      h('span', { class: 'presets-notice-icon' }, D.icon('warn', 14)),
      h('p', null, SESSION_NOTICE));
    root.appendChild(h('div', { class: 'presets-top' },
      h('div', { class: 'presets-row' },
        h('label', { class: 'search' }, h('span', { class: 'search-icon' }, D.icon('search', 14)), searchEl, clear),
        menuBtn),
      h('div', { class: 'presets-row' }, folderSel, saveBtn)));
    root.appendChild(noticeEl);
    root.appendChild(scrollEl);
    root.appendChild(h('div', { class: 'presets-foot' }, countEl));

    if (window.IntersectionObserver) observer = new IntersectionObserver(onIntersect, { root: scrollEl, rootMargin: '160px 0px' });

    var update = D.debounce(function () { setQuery(searchEl.value); render(); }, 100);
    searchEl.addEventListener('input', update);
    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && searchEl.value) { e.preventDefault(); e.stopPropagation(); clear.click(); }
      else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        update.flush();
        var f = cards()[0];
        if (f) { e.preventDefault(); if (e.key === 'Enter') f.click(); else f.focus(); }
      }
    });
    clear.addEventListener('click', function () { update.cancel(); setQuery(''); render(); searchEl.focus(); });
    folderSel.addEventListener('change', function () { filter = folderSel.value; render(); scrollEl.scrollTop = 0; });
    saveBtn.addEventListener('click', function () { P.saveCurrent(); });
    menuBtn.addEventListener('click', openPanelMenu);

    S.on('image', function () { render(); });
    S.on('look', function (e) {
      if (!e) return;
      if (e.kind === 'replace' || e.kind === 'meta') markCurrent();
      if (e.kind === 'replace' || e.kind === 'structure') refreshSave();
    });
    document.addEventListener('dragover', refuseLookDrop, true);
    document.addEventListener('drop', refuseLookDrop, true);
    window.addEventListener('storage', onStorage);

    render(); // "Loading your saved looks…" until the list arrives
    return readList().then(function () { render(); flushNotes(); });
  };
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/85-scopes.js ---- */
/*
 * ChimeraFX Studio — scopes (UI.scopes): waveform, RGB parade, vectorscope, histogram.
 *
 *   var sc = UI.scopes.create({ mode: 'waveform' });   // + optional { tabs, height, zoom, label }
 *   panel.appendChild(sc.el);
 *   sc.update(rgba8, width, height);                    // or sc.update(imageData) / sc.update({ data, width, height })
 *   sc.setMode('vectorscope');
 *   sc.destroy();
 *   UI.scopes.histogram(rgba8, w, h) -> Uint32Array(256) of Rec.709 luma (exact; opts.maxSamples to subsample)
 *
 * Input is display-referred RGBA8 (what the viewer shows). Inputs are subsampled to
 * <= ~250k samples (all columns kept up to 1600 px wide, rows strided) so a 1400 px
 * preview renders in a few milliseconds. Updates are coalesced to one render per
 * animation frame; hidden scopes (zero size) skip work and render when they become
 * visible (ResizeObserver). Canvases are HiDPI aware. Fully transparent pixels are
 * ignored. Only standard DOM APIs; styles live in ui/widgets.css and are also
 * injected as <style id="gx-scopes-css"> when the first scope is created.
 */
(function (UI, LS) {
  'use strict';
  UI = UI || (window.ChimeraFXUI = window.ChimeraFXUI || {});

  var doc = window.document;
  var TAU = Math.PI * 2;
  var MODES = ['waveform', 'parade', 'vectorscope', 'histogram'];
  var LABELS = { waveform: 'Waveform', parade: 'RGB Parade', vectorscope: 'Vectorscope', histogram: 'Histogram' };
  var TAB_LABELS = { waveform: 'Waveform', parade: 'Parade', vectorscope: 'Vector', histogram: 'Histogram' };
  var FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  // Rec.709 luma weights scaled by 2^16 (sum = 65536) for integer math on 8-bit values.
  var KR = 13933, KG = 46871, KB = 4732;
  // Chroma (|Cb, Cr| of display values) that reaches the graticule circle at zoom 1.
  var VS_RANGE = 0.6;
  var SKIN_DEG = 123;

  /** Tunables (exposed as UI.scopes.config so they can be adjusted during QA). */
  var CONFIG = {
    maxSamples: 250000,
    waveGain: 8,        // a column whose samples fill 1/waveGain of the height renders at full intensity
    vectorGain: 24,     // a cell holding vectorGain x the mean density renders at full intensity
    gamma: 0.5,         // intensity = density^gamma (lifts sparse traces)
    background: '#0a0b0d'
  };

  // Color targets (100% primaries/secondaries, drawn at 75%), Rec.709 Cb/Cr.
  var TARGETS = [['R', [1, 0, 0]], ['Yl', [1, 1, 0]], ['G', [0, 1, 0]], ['Cy', [0, 1, 1]], ['B', [0, 0, 1]], ['Mg', [1, 0, 1]]].map(function (t) {
    var c = t[1], y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return {
      name: t[0], cb: (c[2] - y) / 1.8556, cr: (c[0] - y) / 1.5748,
      color: 'rgba(' + (c[0] ? 255 : 110) + ',' + (c[1] ? 235 : 110) + ',' + (c[2] ? 255 : 110) + ',0.78)'
    };
  });

  function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function now() { return (window.performance && window.performance.now) ? window.performance.now() : Date.now(); }
  function pixelRatio() { var r = window.devicePixelRatio || 1; return r < 1 ? 1 : (r > 3 ? 3 : r); }
  function detach(node) { if (node && node.parentNode) node.parentNode.removeChild(node); }
  function font(px, weight) { return (weight || 500) + ' ' + Math.round(px * 10) / 10 + 'px ' + FONT; }
  /** Pixel-aligned coordinate for a line of width lw (device px). */
  function crisp(v, lw) { return (lw % 2) ? Math.floor(v) + 0.5 : Math.round(v); }

  /** Accepts (rgba8, w, h), (ImageData) or ({ data, width, height }). Returns null when unusable. */
  function asInput(data, w, h) {
    if (data && !(ArrayBuffer.isView(data) || Array.isArray(data)) && data.data && w === undefined) {
      w = data.width;
      h = data.height;
      data = data.data;
    }
    if (!data || !(w > 0) || !(h > 0)) return null;
    w = w | 0;
    var rows = Math.min(h | 0, Math.floor(data.length / (w * 4)));
    if (rows <= 0) return null;
    return { data: data, w: w, h: rows };
  }

  /** Sampling plan: keep up to 1600 columns, stride rows to stay under maxSamples. */
  function plan(w, h, maxSamples) {
    var xStep = Math.max(1, Math.ceil(w / 1600));
    var cols = Math.ceil(w / xStep);
    var yStep = Math.max(1, Math.ceil(cols * h / Math.max(1000, maxSamples || CONFIG.maxSamples)));
    return { xStep: xStep, yStep: yStep, cols: cols };
  }

  /** Rec.709 luma histogram of RGBA8 data -> Uint32Array(256). Exact unless opts.maxSamples is given. */
  function histogram(data, w, h, opts) {
    var src = asInput(data, w, h), out = new Uint32Array(256);
    if (!src) return out;
    var d = src.data, W = src.w, xs = 1, ys = 1;
    if (opts && opts.maxSamples > 0) { var p = plan(W, src.h, opts.maxSamples); xs = p.xStep; ys = p.yStep; }
    var inc = xs * 4;
    for (var y = 0; y < src.h; y += ys) {
      for (var i = y * W * 4, end = i + W * 4; i < end; i += inc) {
        if (d[i + 3] === 0) continue;
        out[(d[i] * KR + d[i + 1] * KG + d[i + 2] * KB + 32768) >> 16]++;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Styles (same rules as the "scopes" section of ui/widgets.css)
  // ---------------------------------------------------------------------------
  var CSS = /*gx-css:begin*/`
:root { --gx-scopes-css: 1; }
.gx-scope-wrap { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.gx-scope { position: relative; height: 170px; min-height: 60px; overflow: hidden; border: 1px solid var(--gx-border-soft, #292d32); border-radius: 8px; background: #0a0b0d; }
.gx-scope > canvas { position: absolute; left: 0; top: 0; display: block; width: 100%; height: 100%; }
.gx-scope-zoom { position: absolute; right: 5px; bottom: 5px; display: none; min-width: 26px; height: 17px; padding: 0 5px; border: 1px solid var(--gx-border, #30353a); border-radius: 5px; outline: none; background: rgba(21, 24, 26, 0.85); color: var(--gx-muted, #8f969d); font: inherit; font-size: 10px; font-weight: 600; line-height: 15px; font-variant-numeric: tabular-nums; cursor: pointer; transition: color 0.12s, border-color 0.12s; }
.gx-scope[data-mode="vectorscope"] > .gx-scope-zoom { display: block; }
.gx-scope-zoom:hover { border-color: var(--gx-border-hi, #383e45); color: var(--gx-text, #dadde0); }
.gx-scope-zoom:focus-visible { border-color: var(--gx-accent, #ff964f); }
.gx-scope-tabs { display: flex; gap: 2px; padding: 2px; border: 1px solid var(--gx-border-soft, #292d32); border-radius: 8px; background: var(--gx-field, #15181a); }
.gx-scope-tab { flex: 1 1 0; min-width: 0; height: 20px; margin: 0; padding: 0 4px; overflow: hidden; border: 0; border-radius: 6px; outline: none; background: transparent; color: var(--gx-muted, #8f969d); font: inherit; font-size: 11px; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; transition: background-color 0.12s, color 0.12s, box-shadow 0.12s; }
.gx-scope-tab:hover { color: var(--gx-text, #dadde0); }
.gx-scope-tab.is-on { background: var(--gx-raised, #262a2f); color: var(--gx-text, #dadde0); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 1px 2px rgba(0, 0, 0, 0.5); }
.gx-scope-tab:focus-visible { box-shadow: inset 0 0 0 2px rgba(255, 150, 79, 0.7); }
`/*gx-css:end*/;

  var stylesDone = false;
  function ensureStyles() {
    if (stylesDone || !doc) return;
    stylesDone = true;
    if (doc.getElementById('gx-scopes-css')) return;
    try {
      var marker = window.getComputedStyle(doc.documentElement).getPropertyValue('--gx-scopes-css');
      if (marker && String(marker).trim()) return;
    } catch (e) { /* ignore */ }
    var st = doc.createElement('style');
    st.id = 'gx-scopes-css';
    st.textContent = CSS;
    var head = doc.head || doc.getElementsByTagName('head')[0] || doc.documentElement;
    head.insertBefore(st, head.firstChild);
  }

  // ---------------------------------------------------------------------------
  // create({ mode, tabs, height, zoom, label, onModeChange })
  // ---------------------------------------------------------------------------
  function create(opts) {
    opts = opts || {};
    ensureStyles();
    var mode = MODES.indexOf(opts.mode) >= 0 ? opts.mode : 'waveform';
    var zoom = opts.zoom === 2 ? 2 : 1;
    var showLabel = opts.label !== false;
    var src = null, rafId = 0, destroyed = false, lastMs = 0;
    var bufs = {};

    var canvas = doc.createElement('canvas');
    canvas.setAttribute('role', 'img');
    var zoomBtn = doc.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'gx-scope-zoom';
    zoomBtn.title = 'Vectorscope zoom';
    var box = doc.createElement('div');
    box.className = 'gx-scope';
    box.appendChild(canvas);
    box.appendChild(zoomBtn);
    if (opts.height) box.style.height = typeof opts.height === 'number' ? opts.height + 'px' : String(opts.height);

    var root = box, tabBtns = {};
    if (opts.tabs) {
      root = doc.createElement('div');
      root.className = 'gx-scope-wrap';
      var bar = doc.createElement('div');
      bar.className = 'gx-scope-tabs';
      bar.setAttribute('role', 'tablist');
      bar.setAttribute('aria-label', 'Scope');
      MODES.forEach(function (m) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'gx-scope-tab';
        b.setAttribute('role', 'tab');
        b.textContent = TAB_LABELS[m];
        b.title = LABELS[m];
        b.addEventListener('click', function () { setMode(m, true); });
        tabBtns[m] = b;
        bar.appendChild(b);
      });
      bar.addEventListener('keydown', function (e) {
        var i = MODES.indexOf(mode);
        if (e.key === 'ArrowRight') i = (i + 1) % MODES.length;
        else if (e.key === 'ArrowLeft') i = (i - 1 + MODES.length) % MODES.length;
        else return;
        e.preventDefault();
        e.stopPropagation();
        setMode(MODES[i], true);
        tabBtns[MODES[i]].focus();
      });
      root.appendChild(bar);
      root.appendChild(box);
    }

    function paintChrome() {
      box.setAttribute('data-mode', mode);
      canvas.setAttribute('aria-label', LABELS[mode]);
      zoomBtn.textContent = zoom + '×';
      zoomBtn.setAttribute('aria-label', 'Vectorscope zoom ' + zoom + 'x');
      MODES.forEach(function (m) {
        var b = tabBtns[m];
        if (!b) return;
        b.classList.toggle('is-on', m === mode);
        b.setAttribute('aria-selected', m === mode ? 'true' : 'false');
        b.tabIndex = m === mode ? 0 : -1;
      });
    }
    zoomBtn.addEventListener('click', function () { setZoom(zoom === 2 ? 1 : 2); });

    function setMode(m, fromUser) {
      if (MODES.indexOf(m) < 0 || m === mode) return;
      mode = m;
      paintChrome();
      schedule();
      if (fromUser && typeof opts.onModeChange === 'function') opts.onModeChange(m);
    }
    function setZoom(z) {
      z = z === 2 ? 2 : 1;
      if (z === zoom) return;
      zoom = z;
      paintChrome();
      schedule();
    }

    // --- scheduling -------------------------------------------------------------
    function schedule() {
      if (destroyed || rafId) return;
      rafId = window.requestAnimationFrame ? window.requestAnimationFrame(frame) : setTimeout(frame, 16);
    }
    function cancel() {
      if (!rafId) return;
      if (window.cancelAnimationFrame) window.cancelAnimationFrame(rafId); else clearTimeout(rafId);
      rafId = 0;
    }
    function frame() { rafId = 0; render(); }

    var ro = null, onResize = null, hiddenTimer = 0;
    if (typeof window.ResizeObserver === 'function') {
      ro = new window.ResizeObserver(function () { schedule(); });
      ro.observe(box);
    } else {
      onResize = function () { schedule(); };
      window.addEventListener('resize', onResize);
      schedule();
    }
    /** Without ResizeObserver a hidden scope re-checks its size a few times per second. */
    function retryWhenHidden() {
      if (ro || hiddenTimer || destroyed) return;
      hiddenTimer = setTimeout(function () { hiddenTimer = 0; schedule(); }, 300);
    }

    // --- buffers ----------------------------------------------------------------
    function u32(name, n) {
      var a = bufs[name];
      if (!a || a.length !== n) a = bufs[name] = new Uint32Array(n);
      else a.fill(0);
      return a;
    }
    function offscreen(w, h) {
      var o = bufs.off;
      if (!o) {
        var c = doc.createElement('canvas');
        o = bufs.off = { canvas: c, ctx: c.getContext('2d'), img: null };
      }
      if (o.canvas.width !== w || o.canvas.height !== h) { o.canvas.width = w; o.canvas.height = h; o.img = null; }
      if (!o.img && o.ctx) o.img = o.ctx.createImageData(w, h);
      return o;
    }
    /** x -> grid column for the waveform (cached per image width / grid width). */
    function colMap(w, gw) {
      var m = bufs.colMap;
      if (!m || m.w !== w || m.gw !== gw) {
        var a = new Int32Array(w);
        for (var x = 0; x < w; x++) a[x] = Math.min(gw - 1, Math.floor(x * gw / w));
        m = bufs.colMap = { w: w, gw: gw, a: a };
      }
      return m.a;
    }
    /** 8-bit value -> row offset (row * gw) in the waveform grid. */
    function rowMap(gw, gh) {
      var m = bufs.rowMap;
      if (!m || m.gw !== gw || m.gh !== gh) {
        var a = new Int32Array(256);
        for (var v = 0; v < 256; v++) a[v] = Math.round((255 - v) / 255 * (gh - 1)) * gw;
        m = bufs.rowMap = { gw: gw, gh: gh, a: a };
      }
      return m.a;
    }

    // --- render -----------------------------------------------------------------
    function render() {
      cancel();
      if (destroyed) return lastMs;
      var cw = box.clientWidth, ch = box.clientHeight;
      if (!(cw > 0 && ch > 0)) { retryWhenHidden(); return lastMs; } // hidden: re-rendered when shown
      var r = pixelRatio();
      var W = Math.max(1, Math.round(cw * r)), H = Math.max(1, Math.round(ch * r));
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;
      var ctx = canvas.getContext('2d');
      if (!ctx) return lastMs;
      var t0 = now();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = CONFIG.background;
      ctx.fillRect(0, 0, W, H);
      var g = { ctx: ctx, W: W, H: H, r: r, lw: Math.max(1, Math.round(r)) };
      if (mode === 'waveform') drawWave(g, false);
      else if (mode === 'parade') drawWave(g, true);
      else if (mode === 'vectorscope') drawVector(g);
      else drawHistogram(g);
      if (showLabel) drawLabel(g);
      lastMs = now() - t0;
      return lastMs;
    }

    function drawLabel(g) {
      var ctx = g.ctx, r = g.r;
      ctx.save();
      ctx.font = font(8.5 * r, 600);
      ctx.fillStyle = 'rgba(150,156,166,0.55)';
      ctx.textBaseline = 'top';
      // Histogram: centered, clear of the clipping markers in both top corners.
      ctx.textAlign = mode === 'histogram' ? 'center' : 'right';
      ctx.fillText(LABELS[mode].toUpperCase(), mode === 'histogram' ? g.W / 2 : g.W - 6 * r, 4 * r);
      ctx.restore();
    }

    // --- waveform / parade -------------------------------------------------------
    var WAVE_COLORS = { luma: [196, 236, 228], r: [255, 88, 80], g: [72, 226, 116], b: [86, 146, 255] };

    function drawWave(g, parade) {
      var ctx = g.ctx, r = g.r;
      var left = Math.round(20 * r), right = g.W - Math.round(6 * r), top = Math.round(8 * r), bottom = g.H - Math.round(7 * r);
      var pw = Math.max(4, right - left), ph = Math.max(4, bottom - top);
      var n = parade ? 3 : 1, gap = parade ? Math.round(6 * r) : 0;
      var subW = Math.max(2, Math.floor((pw - gap * (n - 1)) / n));
      var subs = [];
      for (var k = 0; k < n; k++) subs.push(left + k * (subW + gap));
      waveGraticule(g, subs, subW, top, ph, parade);
      if (!src) return;
      var P = plan(src.w, src.h);
      var gw = Math.max(1, Math.min(subW, P.cols, 1024)), gh = Math.max(2, Math.min(ph, 512));
      var acc = accumulateWave(P, gw, gh, parade);
      var off = offscreen(gw * n, gh);
      if (!off.img) return;
      var colors = parade ? [WAVE_COLORS.r, WAVE_COLORS.g, WAVE_COLORS.b] : [WAVE_COLORS.luma];
      for (k = 0; k < n; k++) paintWave(off.img, gw * n, k * gw, gw, gh, acc.counts[k], acc.colCount, colors[k]);
      off.ctx.putImageData(off.img, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      for (k = 0; k < n; k++) ctx.drawImage(off.canvas, k * gw, 0, gw, gh, subs[k], top, subW, ph);
      ctx.restore();
    }

    function accumulateWave(P, gw, gh, parade) {
      var d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4;
      var cells = gw * gh, colOf = colMap(w, gw), rowOf = rowMap(gw, gh), colCount = u32('wcol', gw);
      var x, y, i, col;
      if (!parade) {
        var c0 = u32('w0', cells);
        for (y = 0; y < h; y += ys) {
          for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
            if (d[i + 3] === 0) continue;
            col = colOf[x];
            c0[rowOf[(d[i] * KR + d[i + 1] * KG + d[i + 2] * KB + 32768) >> 16] + col]++;
            colCount[col]++;
          }
        }
        return { counts: [c0], colCount: colCount };
      }
      var cr = u32('w0', cells), cg = u32('w1', cells), cb = u32('w2', cells);
      for (y = 0; y < h; y += ys) {
        for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
          if (d[i + 3] === 0) continue;
          col = colOf[x];
          cr[rowOf[d[i]] + col]++;
          cg[rowOf[d[i + 1]] + col]++;
          cb[rowOf[d[i + 2]] + col]++;
          colCount[col]++;
        }
      }
      return { counts: [cr, cg, cb], colCount: colCount };
    }

    /** Writes one channel's trace into the ImageData at column offset x0 (stride = image width). */
    function paintWave(img, stride, x0, gw, gh, counts, colCount, color) {
      var d = img.data, gamma = CONFIG.gamma, sq = gamma === 0.5;
      var inv = bufs.waveInv;
      if (!inv || inv.length < gw) inv = bufs.waveInv = new Float32Array(Math.max(gw, 64));
      // density 1 == the column's samples spread over gh / waveGain rows
      for (var x = 0; x < gw; x++) inv[x] = colCount[x] > 0 ? gh / (colCount[x] * CONFIG.waveGain) : 0;
      var cr = color[0], cg = color[1], cb = color[2];
      for (var y = 0; y < gh; y++) {
        var row = y * gw, o = (y * stride + x0) * 4;
        for (x = 0; x < gw; x++, o += 4) {
          var c = counts[row + x];
          if (c === 0) { d[o + 3] = 0; continue; }
          var t = c * inv[x];
          t = t >= 1 ? 1 : (sq ? Math.sqrt(t) : Math.pow(t, gamma));
          var wht = t * t * t * 0.5; // dense areas bloom toward white
          d[o] = cr + (255 - cr) * wht;
          d[o + 1] = cg + (255 - cg) * wht;
          d[o + 2] = cb + (255 - cb) * wht;
          d[o + 3] = t * 255;
        }
      }
    }

    function waveGraticule(g, subs, subW, top, ph, parade) {
      var ctx = g.ctx, r = g.r, lw = g.lw, levels = [0, 0.25, 0.5, 0.75, 1], k, j;
      ctx.save();
      ctx.lineWidth = lw;
      for (k = 0; k < subs.length; k++) {
        ctx.fillStyle = 'rgba(255,255,255,0.018)';
        ctx.fillRect(subs[k], top, subW, ph);
        for (j = 0; j < levels.length; j++) {
          var y = crisp(top + (1 - levels[j]) * (ph - 1), lw);
          ctx.strokeStyle = (levels[j] === 0 || levels[j] === 1) ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.065)';
          ctx.beginPath();
          ctx.moveTo(subs[k], y);
          ctx.lineTo(subs[k] + subW, y);
          ctx.stroke();
        }
      }
      ctx.font = font(8.5 * r);
      ctx.fillStyle = 'rgba(176,182,192,0.55)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (j = 0; j < levels.length; j++) {
        ctx.fillText(String(levels[j] * 100), subs[0] - 4 * r, clamp(top + (1 - levels[j]) * (ph - 1), top + 4 * r, top + ph - 4 * r));
      }
      if (parade) {
        var names = ['R', 'G', 'B'], cols = ['rgba(255,110,100,0.8)', 'rgba(100,230,135,0.8)', 'rgba(110,160,255,0.85)'];
        ctx.font = font(8.5 * r, 700);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        for (k = 0; k < subs.length; k++) {
          ctx.fillStyle = cols[k];
          ctx.fillText(names[k], subs[k] + 3 * r, top + ph - 2 * r);
        }
      }
      ctx.restore();
    }

    // --- vectorscope ---------------------------------------------------------------
    /** Lookup tables (B-Y, R-Y in 8-bit units, offset by 255) -> grid x / y, -1 outside. */
    function vecMaps(gs) {
      var m = bufs.vecMaps;
      if (!m || m.gs !== gs || m.zoom !== zoom) {
        var cbX = new Int16Array(511), crY = new Int16Array(511), k = zoom * gs / (2 * VS_RANGE);
        for (var i = 0; i < 511; i++) {
          var v = (i - 255) / 255;
          var gx = Math.floor(gs / 2 + v / 1.8556 * k), gy = Math.floor(gs / 2 - v / 1.5748 * k);
          cbX[i] = gx >= 0 && gx < gs ? gx : -1;
          crY[i] = gy >= 0 && gy < gs ? gy : -1;
        }
        m = bufs.vecMaps = { gs: gs, zoom: zoom, cbX: cbX, crY: crY };
      }
      return m;
    }
    /** Per-cell trace color: the hue/chroma of that position at a fixed luma (classic colored scope). */
    function vecColors(gs) {
      var m = bufs.vecColors;
      if (!m || m.gs !== gs || m.zoom !== zoom) {
        var a = new Uint8ClampedArray(gs * gs * 3), s = 2 * VS_RANGE / (zoom * gs), boost = 1.7, Yv = 0.62, p = 0;
        for (var gy = 0; gy < gs; gy++) {
          var cr = (gs / 2 - (gy + 0.5)) * s * boost;
          for (var gx = 0; gx < gs; gx++, p += 3) {
            var cb = ((gx + 0.5) - gs / 2) * s * boost;
            a[p] = (Yv + 1.5748 * cr) * 255;
            a[p + 1] = (Yv - 0.1873 * cb - 0.4681 * cr) * 255;
            a[p + 2] = (Yv + 1.8556 * cb) * 255;
          }
        }
        m = bufs.vecColors = { gs: gs, zoom: zoom, a: a };
      }
      return m.a;
    }

    function drawVector(g) {
      var ctx = g.ctx, r = g.r;
      var pad = Math.round(10 * r);
      var S = Math.max(8, Math.min(g.W, g.H) - 2 * pad), R = S / 2;
      var cx = Math.round(g.W / 2), cy = Math.round(g.H / 2);
      vectorBase(g, cx, cy, R);
      if (src) {
        var P = plan(src.w, src.h);
        var gs = Math.max(16, Math.min(Math.round(S), 512));
        var maps = vecMaps(gs), cbX = maps.cbX, crY = maps.crY;
        var counts = u32('vc', gs * gs), total = 0;
        var d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4, x, y, i;
        for (y = 0; y < h; y += ys) {
          for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
            if (d[i + 3] === 0) continue;
            var R8 = d[i], B8 = d[i + 2], Y8 = (R8 * KR + d[i + 1] * KG + B8 * KB + 32768) >> 16;
            var gx = cbX[B8 - Y8 + 255], gy = crY[R8 - Y8 + 255];
            if (gx < 0 || gy < 0) continue;
            counts[gy * gs + gx]++;
            total++;
          }
        }
        var off = offscreen(gs, gs);
        if (off.img && total > 0) {
          var px = off.img.data, col = vecColors(gs), gamma = CONFIG.gamma, sq = gamma === 0.5;
          var inv = 1 / Math.max(1, CONFIG.vectorGain * total / (gs * gs));
          for (var c = 0, o = 0, q = 0, n = gs * gs; c < n; c++, o += 4, q += 3) {
            var cnt = counts[c];
            if (cnt === 0) { px[o + 3] = 0; continue; }
            var t = cnt * inv;
            t = t >= 1 ? 1 : (sq ? Math.sqrt(t) : Math.pow(t, gamma));
            var wht = t * t * 0.55;
            px[o] = col[q] + (255 - col[q]) * wht;
            px[o + 1] = col[q + 1] + (255 - col[q + 1]) * wht;
            px[o + 2] = col[q + 2] + (255 - col[q + 2]) * wht;
            px[o + 3] = t * 255;
          }
          off.ctx.putImageData(off.img, 0, 0);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(off.canvas, 0, 0, gs, gs, cx - R, cy - R, S, S);
          ctx.restore();
        }
      }
      vectorOverlay(g, cx, cy, R);
    }

    function vectorBase(g, cx, cy, R) {
      var ctx = g.ctx, r = g.r, lw = g.lw, a;
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.022)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.beginPath();
      ctx.moveTo(crisp(cx - R, lw), crisp(cy, lw)); ctx.lineTo(crisp(cx + R, lw), crisp(cy, lw));
      ctx.moveTo(crisp(cx, lw), crisp(cy - R, lw)); ctx.lineTo(crisp(cx, lw), crisp(cy + R, lw));
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, TAU); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.17)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
      // 10° ticks (every 30° longer) just inside the circle
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.beginPath();
      for (var deg = 0; deg < 360; deg += 10) {
        a = deg * Math.PI / 180;
        var len = (deg % 30 === 0 ? 5 : 2.5) * r, ca = Math.cos(a), sa = Math.sin(a);
        ctx.moveTo(cx + ca * R, cy - sa * R);
        ctx.lineTo(cx + ca * (R - len), cy - sa * (R - len));
      }
      ctx.stroke();
      ctx.restore();
    }

    function vectorOverlay(g, cx, cy, R) {
      var ctx = g.ctx, r = g.r, lw = g.lw;
      ctx.save();
      // skin-tone line (~123°, between red and yellow)
      var a = SKIN_DEG * Math.PI / 180;
      ctx.lineWidth = lw;
      ctx.strokeStyle = 'rgba(255,190,145,0.55)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R);
      ctx.stroke();
      // 75% targets
      var k = zoom * R / VS_RANGE, half = 3.5 * r;
      ctx.font = font(8 * r, 600);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      TARGETS.forEach(function (t) {
        var px = cx + t.cb * 0.75 * k, py = cy - t.cr * 0.75 * k;
        var dx = px - cx, dy = py - cy, dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > R - half) return;
        ctx.strokeStyle = t.color;
        ctx.strokeRect(Math.round(px - half) + 0.5, Math.round(py - half) + 0.5, Math.round(2 * half), Math.round(2 * half));
        var lx = px + dx / (dist || 1) * 11 * r, ly = py + dy / (dist || 1) * 11 * r;
        if (Math.sqrt((lx - cx) * (lx - cx) + (ly - cy) * (ly - cy)) < R - 4 * r) {
          ctx.fillStyle = t.color;
          ctx.fillText(t.name, lx, ly);
        }
      });
      // center cross
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.beginPath();
      ctx.moveTo(cx - 4 * r, crisp(cy, lw)); ctx.lineTo(cx + 4 * r, crisp(cy, lw));
      ctx.moveTo(crisp(cx, lw), cy - 4 * r); ctx.lineTo(crisp(cx, lw), cy + 4 * r);
      ctx.stroke();
      ctx.restore();
    }

    // --- histogram -------------------------------------------------------------------
    function drawHistogram(g) {
      var ctx = g.ctx, r = g.r, lw = g.lw;
      var left = Math.round(6 * r), right = g.W - Math.round(6 * r), top = Math.round(16 * r), bottom = g.H - Math.round(6 * r);
      var pw = Math.max(4, right - left), ph = Math.max(4, bottom - top), i, q;
      ctx.save();
      ctx.lineWidth = lw;
      ctx.fillStyle = 'rgba(255,255,255,0.018)';
      ctx.fillRect(left, top, pw, ph);
      ctx.strokeStyle = 'rgba(255,255,255,0.065)';
      ctx.beginPath();
      for (q = 1; q < 4; q++) {
        var gx = crisp(left + pw * q / 4, lw);
        ctx.moveTo(gx, top); ctx.lineTo(gx, bottom);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.beginPath(); ctx.moveTo(left, crisp(bottom, lw)); ctx.lineTo(right, crisp(bottom, lw)); ctx.stroke();
      ctx.restore();
      if (!src) return;

      var P = plan(src.w, src.h), d = src.data, w = src.w, h = src.h, xs = P.xStep, ys = P.yStep, inc = xs * 4;
      var hr = u32('hr', 256), hg = u32('hg', 256), hb = u32('hb', 256), hl = u32('hl', 256), total = 0, x, y;
      for (y = 0; y < h; y += ys) {
        for (x = 0, i = y * w * 4; x < w; x += xs, i += inc) {
          if (d[i + 3] === 0) continue;
          var R8 = d[i], G8 = d[i + 1], B8 = d[i + 2];
          hr[R8]++; hg[G8]++; hb[B8]++;
          hl[(R8 * KR + G8 * KG + B8 * KB + 32768) >> 16]++;
          total++;
        }
      }
      if (!total) return;
      // Robust scale: 3-tap smoothed max over bins 1..254 (clipped spikes at 0/255 don't flatten the rest).
      var m = 0, lists = [hr, hg, hb, hl];
      for (q = 0; q < 4; q++) {
        var hh = lists[q];
        for (i = 1; i < 255; i++) { var s = (hh[i - 1] + 2 * hh[i] + hh[i + 1]) / 4; if (s > m) m = s; }
      }
      if (!(m > 0)) m = total;
      function path(hh, close) {
        ctx.beginPath();
        if (close) ctx.moveTo(left, bottom);
        for (var b = 0; b < 256; b++) {
          var px = left + (b + 0.5) / 256 * pw, py = bottom - Math.min(1, hh[b] / m) * ph;
          if (!close && b === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        if (close) { ctx.lineTo(right, bottom); ctx.closePath(); }
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      path(hr, true); ctx.fillStyle = 'rgba(255,70,60,0.52)'; ctx.fill();
      path(hg, true); ctx.fillStyle = 'rgba(60,215,95,0.46)'; ctx.fill();
      path(hb, true); ctx.fillStyle = 'rgba(70,125,255,0.6)'; ctx.fill();
      ctx.restore();
      ctx.save();
      path(hl, false);
      ctx.lineWidth = Math.max(1, r);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(236,236,236,0.8)';
      ctx.stroke();
      // Clipping indicators (> 0.2% of samples at 0 or 255), colored by the clipped channels.
      var lim = total * 0.002, sz = 6 * r;
      function marker(isHigh) {
        var b = isHigh ? 255 : 0, cr = hr[b] > lim, cg = hg[b] > lim, cb = hb[b] > lim;
        if (!(cr || cg || cb || hl[b] > lim)) return;
        ctx.fillStyle = 'rgb(' + (cr ? 255 : 90) + ',' + (cg ? 235 : 90) + ',' + (cb ? 255 : 90) + ')';
        if (!(cr || cg || cb)) ctx.fillStyle = '#ececec';
        var x0 = isHigh ? right : left, dir = isHigh ? -1 : 1;
        ctx.beginPath();
        ctx.moveTo(x0, top - 2 * r - sz);
        ctx.lineTo(x0 + dir * sz, top - 2 * r - sz);
        ctx.lineTo(x0, top - 2 * r);
        ctx.closePath();
        ctx.fill();
      }
      marker(false);
      marker(true);
      ctx.restore();
    }

    // --- API -------------------------------------------------------------------------
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancel();
      clearTimeout(hiddenTimer);
      if (ro) ro.disconnect();
      if (onResize) window.removeEventListener('resize', onResize);
      detach(root);
      src = null;
      bufs = {};
    }

    paintChrome();
    return {
      el: root,
      canvas: canvas,
      setMode: function (m) { setMode(m, false); },
      getMode: function () { return mode; },
      /** update(rgba8, width, height) | update(imageData) | update({ data, width, height }) — coalesced per frame. */
      update: function (data, width, height) { src = asInput(data, width, height); schedule(); },
      clear: function () { src = null; schedule(); },
      /** Renders synchronously (benchmarks/tests); returns the render time in ms. */
      render: render,
      setZoom: setZoom,
      getZoom: function () { return zoom; },
      lastRenderMs: function () { return lastMs; },
      destroy: destroy
    };
  }

  UI.scopes = {
    create: create,
    histogram: histogram,
    MODES: MODES.slice(),
    LABELS: LABELS,
    config: CONFIG,
    ensureStyles: ensureStyles,
    css: CSS
  };

  // No DOM work at load time: ensureStyles() runs when the first scope is created.
})(window.ChimeraFXUI, window.ChimeraFX);


/* ---- ui/src/90-app.js ---- */
/*
 * ChimeraFX Studio — application shell (UI.app).
 *
 * Boot: waits for DOMContentLoaded, initialises the modules, then UI.host.init():
 *   browser    starts on a procedurally generated "golden-hour street" sample
 *              (or the image the user opens / drops / pastes)
 *   photoshop  uses the proxy image + look sent by the ChimeraFX plugin
 *   photopea   uses the full-resolution image read from the Photopea document (Apply adds a
 *              layer and the Studio stays open; Reload reads the image again)
 *   blender    the frame rendered for the ChimeraFX node (Apply stores the look in the node)
 *   craft      the active layer of a Craft app (PhotoCraft…), read by the ChimeraFX bridge: Apply
 *              renders the look there at full size as a new layer, the Studio stays open and
 *              Reload reads the layer again (docs/CRAFT.md)
 * Also: toolbar (look name, undo/redo, Before/Split/After, Fit/100%, Scopes, Look
 * menu, Export or Cancel/Apply), side panels, scopes dock, file import/export,
 * busy overlays and session persistence.
 */
(function (UI, LS) {
  'use strict';

  var D = UI.dom, S = UI.state, h = D.h;
  var A = UI.app = {};
  var IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  var MOD = IS_MAC ? '⌘' : 'Ctrl+';
  var SHIFT = IS_MAC ? '⇧' : 'Shift+';
  var SAMPLE_NAME = 'Sample — Golden Hour Street';

  var app, viewSeg, zoomLabel, lookNameBtn, lookNameText, undoBtn, redoBtn, scopesBtn, hostInfo, statusPill, passLayersBtn;
  var leftOpen = true, rightOpen = true, leftUserSet = false, narrow = false;
  var applyBusy = null;
  var bootFailed = false; // Photoshop mode: the handshake failed, so Apply must stay off
  var scopesApi = null;
  var settings = {};

  // ===========================================================================
  // Sample image: a procedural golden-hour street (all shapes drawn here).
  // ===========================================================================
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function generateSample(W, H) {
    W = W || 1600; H = H || 900;
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var g = c.getContext('2d');
    var rnd = mulberry32(0x6f7a1a);
    var u = W / 1600; // scale factor for absolute sizes
    var horizon = H * 0.6, vpX = W * 0.6, vpY = horizon;
    var sunX = W * 0.655, sunY = H * 0.515;
    var FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
    var i, j;

    function poly(pts, fill) {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (var k = 1; k < pts.length; k++) g.lineTo(pts[k][0], pts[k][1]);
      g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
    }
    function ellipse(x, y, rx, ry, fill, rot) {
      g.beginPath();
      g.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot || 0, 0, Math.PI * 2);
      if (fill) { g.fillStyle = fill; g.fill(); }
    }
    function glowDot(x, y, r, inner, outer) {
      var gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, inner); gr.addColorStop(0.25, outer); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    function neonText(text, x, y, size, color, opts) {
      opts = opts || {};
      g.save();
      g.font = '700 ' + Math.round(size) + 'px ' + FONT;
      g.textAlign = opts.align || 'center';
      g.textBaseline = 'middle';
      g.shadowColor = color;
      g.shadowBlur = size * 0.7;
      g.lineWidth = Math.max(1.5, size * 0.09);
      g.strokeStyle = color;
      g.strokeText(text, x, y);
      g.shadowBlur = size * 0.35;
      g.fillStyle = opts.core || '#ffffff';
      g.globalAlpha = 0.85;
      g.fillText(text, x, y);
      g.restore();
    }
    function bladeSign(x, y, w, hh, letters, color) {
      g.save();
      g.fillStyle = '#17121a';
      g.shadowColor = color; g.shadowBlur = 22 * u;
      g.fillRect(x, y, w, hh);
      g.shadowBlur = 0;
      g.strokeStyle = color; g.lineWidth = 2.5 * u;
      g.strokeRect(x + 4 * u, y + 4 * u, w - 8 * u, hh - 8 * u);
      g.restore();
      var step = (hh - 16 * u) / letters.length;
      for (var k = 0; k < letters.length; k++) neonText(letters.charAt(k), x + w / 2, y + 8 * u + step * (k + 0.5), Math.min(w * 0.62, step * 0.82), color);
    }

    // --- Sky ---------------------------------------------------------------
    var sky = g.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#0f1f38');
    sky.addColorStop(0.3, '#2f4d74');
    sky.addColorStop(0.56, '#a9776f');
    sky.addColorStop(0.8, '#f09d58');
    sky.addColorStop(1, '#ffcc86');
    g.fillStyle = sky;
    g.fillRect(0, 0, W, horizon + 2);
    var halo = g.createRadialGradient(sunX, sunY, 0, sunX, sunY, W * 0.5);
    halo.addColorStop(0, 'rgba(255,238,196,0.95)');
    halo.addColorStop(0.07, 'rgba(255,206,130,0.75)');
    halo.addColorStop(0.28, 'rgba(255,150,80,0.30)');
    halo.addColorStop(1, 'rgba(255,120,60,0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, W, horizon + 2);
    // Thin clouds lit from below.
    for (i = 0; i < 11; i++) {
      var cy = H * (0.08 + rnd() * 0.36), cx = W * (rnd() * 1.1 - 0.05);
      var cw = W * (0.12 + rnd() * 0.26), chh = H * (0.004 + rnd() * 0.01);
      var warm = cy > H * 0.28;
      for (j = 0; j < 4; j++) {
        ellipse(cx + (rnd() - 0.5) * cw * 0.3, cy + (rnd() - 0.5) * chh * 2, cw * (0.5 + rnd() * 0.5), chh * (0.8 + rnd() * 0.8),
          warm ? 'rgba(255,' + (150 + Math.round(rnd() * 50)) + ',120,0.16)' : 'rgba(170,160,205,0.13)');
      }
    }
    ellipse(sunX, sunY, H * 0.036, H * 0.036, '#fff7e2');
    glowDot(sunX, sunY, H * 0.09, 'rgba(255,250,235,0.9)', 'rgba(255,214,150,0.5)');

    // --- Skyline (far haze + near silhouettes) ----------------------------------
    function skyline(baseY, minH, maxH, color, windows) {
      var x = -10 * u;
      while (x < W) {
        var bw = (34 + rnd() * 70) * u, bh = minH + rnd() * (maxH - minH);
        g.fillStyle = color;
        g.fillRect(x, baseY - bh, bw + 1, bh + 2);
        if (rnd() < 0.25) g.fillRect(x + bw * 0.45, baseY - bh - 18 * u * rnd() - 6 * u, 2 * u, 26 * u);
        if (windows) {
          for (var wy = baseY - bh + 8 * u; wy < baseY - 8 * u; wy += 9 * u) {
            for (var wx = x + 5 * u; wx < x + bw - 6 * u; wx += 8 * u) {
              if (rnd() < 0.09) { g.fillStyle = rnd() < 0.7 ? 'rgba(255,205,120,0.85)' : 'rgba(170,220,255,0.7)'; g.fillRect(wx, wy, 3 * u, 4 * u); }
            }
          }
        }
        x += bw + (rnd() < 0.3 ? rnd() * 18 * u : 0);
      }
    }
    skyline(horizon + 2, H * 0.05, H * 0.16, 'rgba(120,86,104,0.75)', false);
    skyline(horizon + 2, H * 0.03, H * 0.11, '#3b2c42', true);

    // --- Ground + road ---------------------------------------------------------
    var ground = g.createLinearGradient(0, horizon, 0, H);
    ground.addColorStop(0, '#4a3632');
    ground.addColorStop(0.35, '#2a2226');
    ground.addColorStop(1, '#0e0d11');
    g.fillStyle = ground;
    g.fillRect(0, horizon, W, H - horizon);
    var road = [[W * 0.1, H], [vpX - 4 * u, vpY], [vpX + 4 * u, vpY], [W * 1.12, H]];
    var roadFill = g.createLinearGradient(0, horizon, 0, H);
    roadFill.addColorStop(0, '#3b3034');
    roadFill.addColorStop(1, '#101014');
    poly(road, roadFill);
    // Sun reflection on the asphalt.
    g.save();
    poly(road);
    g.clip();
    var refl = g.createLinearGradient(0, horizon, 0, H);
    refl.addColorStop(0, 'rgba(255,196,120,0.75)');
    refl.addColorStop(0.5, 'rgba(255,150,80,0.25)');
    refl.addColorStop(1, 'rgba(255,120,60,0.04)');
    poly([[sunX - 10 * u, horizon], [sunX + 10 * u, horizon], [sunX + 230 * u, H], [sunX - 170 * u, H]], refl);
    g.restore();
    // Curbs and lane dashes.
    g.strokeStyle = 'rgba(230,200,170,0.35)';
    g.lineWidth = 2 * u;
    g.beginPath(); g.moveTo(W * 0.1, H); g.lineTo(vpX - 4 * u, vpY); g.stroke();
    g.beginPath(); g.moveTo(W * 1.12, H); g.lineTo(vpX + 4 * u, vpY); g.stroke();
    for (i = 0; i < 9; i++) {
      // Dashes along the lane line, spaced and sized with a simple 1/z perspective.
      var t0 = 1 - 1 / (1 + 0.55 * i), t1 = 1 - 1 / (1 + 0.55 * (i + 0.45));
      var ax = W * 0.66 + (vpX - W * 0.66) * t0, ay = H + (vpY - H) * t0;
      var bx = W * 0.66 + (vpX - W * 0.66) * t1, by = H + (vpY - H) * t1;
      var lw0 = 14 * u * (1 - t0) + 0.5, lw1 = 14 * u * (1 - t1) + 0.5;
      poly([[ax - lw0, ay], [ax + lw0, ay], [bx + lw1, by], [bx - lw1, by]], 'rgba(240,226,200,' + (0.55 * (1 - t0) + 0.15).toFixed(3) + ')');
    }

    // --- Left facade (sunlit, warm) ---------------------------------------------
    var top0 = -H * 0.12, bot0 = H * 0.95, fx1 = W * 0.43;
    function yTop(x) { return top0 + (vpY - top0) * (x / vpX); }
    function yBot(x) { return bot0 + (vpY - bot0) * (x / vpX); }
    var facade = g.createLinearGradient(0, 0, fx1, 0);
    facade.addColorStop(0, '#c0703f');
    facade.addColorStop(0.6, '#93553a');
    facade.addColorStop(1, '#6c4234');
    poly([[0, yTop(0)], [fx1, yTop(fx1)], [fx1, yBot(fx1)], [0, yBot(0)]], facade);
    var depthX = function (d) { return vpX * (1 - 1 / (1 + d)); };
    for (i = 0; i < 14; i++) {
      var xa = depthX(0.12 + i * 0.22), xb = depthX(0.12 + i * 0.22 + 0.13);
      if (xb > fx1 - 4 * u) break;
      for (j = 0; j < 7; j++) {
        var fa = 0.1 + j * 0.105, fb = fa + 0.07;
        if (fb > 0.8) break;
        var p1 = [xa, yTop(xa) + (yBot(xa) - yTop(xa)) * fa], p2 = [xb, yTop(xb) + (yBot(xb) - yTop(xb)) * fa];
        var p3 = [xb, yTop(xb) + (yBot(xb) - yTop(xb)) * fb], p4 = [xa, yTop(xa) + (yBot(xa) - yTop(xa)) * fb];
        var r = rnd();
        var col = r < 0.55 ? 'rgba(255,196,140,0.92)' : (r < 0.8 ? '#2a1d22' : (r < 0.92 ? '#ffd889' : '#5b6f86'));
        poly([p1, p2, p3, p4], col);
      }
    }
    // Storefront band + awning shadow.
    poly([[0, yBot(0) - H * 0.2], [fx1, yBot(fx1) - (yBot(fx1) - yTop(fx1)) * 0.17], [fx1, yBot(fx1)], [0, yBot(0)]], 'rgba(20,14,18,0.78)');
    bladeSign(W * 0.205, H * 0.38, 48 * u, 168 * u, 'BAR', '#ff3b3b');

    // --- Right facade (shade, cool) ---------------------------------------------
    var rx0 = W * 0.765, topR = -H * 0.1, botR = H * 0.99;
    function yTopR(x) { return vpY + (topR - vpY) * ((x - vpX) / (W - vpX)); }
    function yBotR(x) { return vpY + (botR - vpY) * ((x - vpX) / (W - vpX)); }
    var shade = g.createLinearGradient(rx0, 0, W, 0);
    shade.addColorStop(0, '#253149');
    shade.addColorStop(1, '#151d2c');
    poly([[rx0, yTopR(rx0)], [W, yTopR(W)], [W, yBotR(W)], [rx0, yBotR(rx0)]], shade);
    for (i = 0; i < 6; i++) {
      var wx0 = rx0 + (W - rx0) * (0.05 + i * 0.16), wx1 = wx0 + (W - rx0) * 0.09;
      for (j = 0; j < 6; j++) {
        var f0 = 0.06 + j * 0.1, f1 = f0 + 0.06;
        var q = rnd();
        var wc = q < 0.6 ? '#1b2436' : (q < 0.85 ? '#f6c46e' : '#7fb0d8');
        poly([[wx0, yTopR(wx0) + (yBotR(wx0) - yTopR(wx0)) * f0], [wx1, yTopR(wx1) + (yBotR(wx1) - yTopR(wx1)) * f0],
          [wx1, yTopR(wx1) + (yBotR(wx1) - yTopR(wx1)) * f1], [wx0, yTopR(wx0) + (yBotR(wx0) - yTopR(wx0)) * f1]], wc);
      }
    }
    bladeSign(W * 0.845, H * 0.11, 62 * u, 300 * u, 'HOTEL', '#ff2f92');
    // Storefront sign board.
    g.save();
    g.fillStyle = '#0f1420';
    g.shadowColor = '#22e5ff'; g.shadowBlur = 26 * u;
    g.fillRect(W * 0.79, H * 0.585, W * 0.2, H * 0.075);
    g.restore();
    neonText('NOODLES', W * 0.89, H * 0.623, 40 * u, '#25e3ff');
    neonText('OPEN', W * 0.93, H * 0.72, 30 * u, '#ff4a3d', { core: '#ffe2d8' });
    neonText('24H', W * 0.815, H * 0.72, 26 * u, '#3dff8a', { core: '#eafff1' });

    // --- Street life: lamps, cars, traffic light ---------------------------------
    for (i = 0; i < 6; i++) {
      var tt = 1 - 1 / (1 + 0.6 * (i + 0.6));
      var lx = W * 0.14 + (vpX - W * 0.14) * tt, ly = H + (vpY - H) * tt;
      var lh = (1 - tt) * H * 0.55;
      g.strokeStyle = 'rgba(25,20,24,0.95)';
      g.lineWidth = Math.max(1, 6 * u * (1 - tt));
      g.beginPath(); g.moveTo(lx, ly); g.lineTo(lx, ly - lh); g.lineTo(lx + lh * 0.12, ly - lh); g.stroke();
      glowDot(lx + lh * 0.12, ly - lh + 3 * u, 60 * u * (1 - tt) + 6, 'rgba(255,236,190,0.95)', 'rgba(255,180,90,0.45)');
    }
    function car(x, y, s) {
      g.fillStyle = '#121016';
      g.beginPath();
      g.moveTo(x - 60 * s, y); g.lineTo(x - 56 * s, y - 22 * s); g.lineTo(x - 36 * s, y - 40 * s);
      g.lineTo(x + 34 * s, y - 40 * s); g.lineTo(x + 56 * s, y - 22 * s); g.lineTo(x + 60 * s, y);
      g.closePath(); g.fill();
      glowDot(x - 46 * s, y - 16 * s, 26 * s, 'rgba(255,80,60,1)', 'rgba(255,30,30,0.5)');
      glowDot(x + 46 * s, y - 16 * s, 26 * s, 'rgba(255,80,60,1)', 'rgba(255,30,30,0.5)');
    }
    car(W * 0.565, H * 0.685, 0.75 * u);
    car(W * 0.612, H * 0.638, 0.38 * u);
    g.strokeStyle = '#141118';
    g.lineWidth = 5 * u;
    g.beginPath(); g.moveTo(W * 0.745, H * 0.74); g.lineTo(W * 0.745, H * 0.47); g.stroke();
    g.fillStyle = '#141118';
    g.fillRect(W * 0.735, H * 0.42, 22 * u, 62 * u);
    glowDot(W * 0.735 + 11 * u, H * 0.432 + 4 * u, 28 * u, 'rgba(255,70,50,1)', 'rgba(255,40,30,0.45)');
    ellipse(W * 0.735 + 11 * u, H * 0.455 + 10 * u, 5 * u, 5 * u, '#3a2a20');
    ellipse(W * 0.735 + 11 * u, H * 0.478 + 16 * u, 5 * u, 5 * u, '#1f3a2a');

    // --- Foreground figure (warm key light from the sun side) ---------------------
    var fx = W * 0.335, fy = H * 0.585, s = H / 900;
    // Coat.
    g.save();
    var coat = g.createLinearGradient(fx - 160 * s, 0, fx + 170 * s, 0);
    coat.addColorStop(0, '#0f2229');
    coat.addColorStop(0.7, '#1f414a');
    coat.addColorStop(1, '#4a5a52');
    g.fillStyle = coat;
    g.beginPath();
    g.moveTo(fx - 190 * s, H);
    g.bezierCurveTo(fx - 180 * s, H * 0.86, fx - 150 * s, fy + 170 * s, fx - 60 * s, fy + 150 * s);
    g.lineTo(fx + 55 * s, fy + 145 * s);
    g.bezierCurveTo(fx + 150 * s, fy + 160 * s, fx + 185 * s, H * 0.86, fx + 200 * s, H);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(255,176,112,0.55)';
    g.lineWidth = 3 * s;
    g.beginPath();
    g.moveTo(fx + 55 * s, fy + 145 * s);
    g.bezierCurveTo(fx + 150 * s, fy + 160 * s, fx + 185 * s, H * 0.86, fx + 200 * s, H);
    g.stroke();
    g.restore();
    // Neck.
    var neck = g.createLinearGradient(fx - 30 * s, 0, fx + 30 * s, 0);
    neck.addColorStop(0, '#7d4634'); neck.addColorStop(1, '#c98563');
    poly([[fx - 28 * s, fy + 50 * s], [fx + 30 * s, fy + 50 * s], [fx + 34 * s, fy + 150 * s], [fx - 34 * s, fy + 150 * s]], neck);
    // Collar.
    poly([[fx - 62 * s, fy + 150 * s], [fx - 30 * s, fy + 120 * s], [fx, fy + 168 * s]], '#0b1a20');
    poly([[fx + 58 * s, fy + 146 * s], [fx + 30 * s, fy + 118 * s], [fx, fy + 168 * s]], '#183840');
    // Hair (back of the head) then the face.
    ellipse(fx - 10 * s, fy - 26 * s, 66 * s, 70 * s, '#24150f');
    var skin = g.createRadialGradient(fx + 32 * s, fy - 22 * s, 6 * s, fx + 10 * s, fy + 6 * s, 96 * s);
    skin.addColorStop(0, '#f8cfaa');
    skin.addColorStop(0.45, '#df9c74');
    skin.addColorStop(1, '#8f5540');
    ellipse(fx + 8 * s, fy + 4 * s, 52 * s, 70 * s, skin);
    // Hairline fringe over the forehead.
    g.fillStyle = '#24150f';
    g.beginPath();
    g.moveTo(fx - 46 * s, fy - 20 * s);
    g.bezierCurveTo(fx - 30 * s, fy - 78 * s, fx + 40 * s, fy - 86 * s, fx + 58 * s, fy - 34 * s);
    g.bezierCurveTo(fx + 30 * s, fy - 52 * s, fx - 10 * s, fy - 50 * s, fx - 46 * s, fy - 20 * s);
    g.fill();
    // Ear.
    ellipse(fx - 38 * s, fy + 6 * s, 10 * s, 17 * s, '#b06f52');
    // Features (3/4 view toward the light).
    ellipse(fx + 18 * s, fy - 4 * s, 7 * s, 3.4 * s, '#2f1d18');
    ellipse(fx + 45 * s, fy - 5 * s, 5 * s, 3 * s, '#2f1d18');
    g.strokeStyle = 'rgba(60,32,22,0.8)';
    g.lineWidth = 3 * s;
    g.beginPath(); g.moveTo(fx + 8 * s, fy - 16 * s); g.quadraticCurveTo(fx + 20 * s, fy - 22 * s, fx + 30 * s, fy - 16 * s); g.stroke();
    g.beginPath(); g.moveTo(fx + 40 * s, fy - 17 * s); g.quadraticCurveTo(fx + 48 * s, fy - 21 * s, fx + 55 * s, fy - 15 * s); g.stroke();
    g.strokeStyle = 'rgba(120,62,44,0.55)';
    g.lineWidth = 2.4 * s;
    g.beginPath(); g.moveTo(fx + 38 * s, fy + 2 * s); g.quadraticCurveTo(fx + 50 * s, fy + 20 * s, fx + 42 * s, fy + 26 * s); g.stroke();
    ellipse(fx + 33 * s, fy + 42 * s, 12 * s, 4.5 * s, '#a9554a');
    ellipse(fx + 33 * s, fy + 40 * s, 10 * s, 1.6 * s, 'rgba(255,200,180,0.35)');
    // Warm rim light along the lit cheek.
    g.strokeStyle = 'rgba(255,220,170,0.85)';
    g.lineWidth = 3.2 * s;
    g.beginPath();
    g.ellipse(fx + 8 * s, fy + 4 * s, 51 * s, 69 * s, 0, -1.15, 0.95);
    g.stroke();

    // --- Atmosphere ---------------------------------------------------------------
    g.save();
    g.globalCompositeOperation = 'lighter';
    var haze = g.createRadialGradient(sunX, sunY, 0, sunX, sunY, W * 0.6);
    haze.addColorStop(0, 'rgba(90,60,30,0.35)');
    haze.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = haze;
    g.fillRect(0, 0, W, H);
    g.restore();
    var cool = g.createLinearGradient(0, H, W * 0.5, H * 0.55);
    cool.addColorStop(0, 'rgba(18,40,72,0.42)');
    cool.addColorStop(1, 'rgba(18,40,72,0)');
    g.fillStyle = cool;
    g.fillRect(0, 0, W, H);

    // --- Fine noise against banding ----------------------------------------------------
    var img = g.getImageData(0, 0, W, H), d = img.data;
    var nr = mulberry32(0x5eed);
    for (i = 0; i < d.length; i += 4) {
      var n = (nr() + nr() - 1) * 3.2;
      d[i] = d[i] + n; d[i + 1] = d[i + 1] + n; d[i + 2] = d[i + 2] + n; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return { width: W, height: H, data: img.data, canvas: c };
  }

  UI.sample = { generate: generateSample, name: SAMPLE_NAME };

  // ===========================================================================
  // Busy overlay (export / apply progress)
  // ===========================================================================
  function showBusy(opts) {
    opts = opts || {};
    var text = h('div', { class: 'busy-text' }, opts.text || '');
    var fill = h('div', { class: 'busy-fill' });
    var bar = h('div', { class: 'busy-bar' }, fill);
    var cancelBtn = opts.cancellable ? h('button', { type: 'button', class: 'btn btn-sm' }, 'Cancel') : null;
    var card = h('div', { class: 'busy-card', role: 'alertdialog', 'aria-live': 'polite', 'aria-label': opts.title || 'Working' },
      h('div', { class: 'busy-title' }, h('span', { class: 'busy-spin' }, D.icon('spinner', 16)), h('span', null, opts.title || 'Working…')),
      text, bar, cancelBtn ? h('div', { class: 'busy-actions' }, cancelBtn) : null);
    var el = h('div', { class: 'busy-back' }, card);
    D.overlayRoot().appendChild(el);
    D.raf(function () { el.classList.add('is-in'); });
    var cancelFn = null, closed = false;
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        cancelBtn.disabled = true;
        text.textContent = 'Cancelling…';
        if (cancelFn) cancelFn();
      });
      setTimeout(function () { if (!closed) cancelBtn.focus(); }, 30);
    }
    bar.style.visibility = 'hidden';
    return {
      update: function (t, p) {
        if (t !== undefined && t !== null) text.textContent = t;
        if (typeof p === 'number') { bar.style.visibility = ''; fill.style.transform = 'scaleX(' + D.clamp(p, 0, 1) + ')'; }
      },
      onCancel: function (fn) { cancelFn = fn; },
      close: function () {
        if (closed) return;
        closed = true;
        el.classList.remove('is-in');
        setTimeout(function () { D.remove(el); }, 180);
      }
    };
  }
  A.showBusy = showBusy;

  function errText(err) { return (err && err.message) ? err.message : String(err); }
  /** The app the Studio is applying to (Photopea, Blender, a Craft app or Photoshop), for messages. */
  function hostName() {
    if (UI.host.kind === 'craft') return UI.host.appName();
    return UI.host.kind === 'photopea' ? 'Photopea' : UI.host.kind === 'blender' ? 'Blender' : 'Photoshop';
  }

  // ===========================================================================
  // Images
  // ===========================================================================
  var MAX_PIXELS = 40e6;

  function decodeImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, hh = img.naturalHeight;
          if (!w || !hh) throw new Error('The image has no pixels.');
          var k = w * hh > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / (w * hh)) : 1;
          var cw = Math.max(1, Math.round(w * k)), chh = Math.max(1, Math.round(hh * k));
          var c = document.createElement('canvas');
          c.width = cw; c.height = chh;
          var ctx = c.getContext('2d');
          if (k < 1) { ctx.imageSmoothingEnabled = true; try { ctx.imageSmoothingQuality = 'high'; } catch (e) { /* ignore */ } }
          ctx.drawImage(img, 0, 0, cw, chh);
          var id = ctx.getImageData(0, 0, cw, chh);
          URL.revokeObjectURL(url);
          resolve({ width: cw, height: chh, data: id.data, canvas: c, scaled: k < 1, originalWidth: w, originalHeight: hh });
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('This file could not be decoded as an image by the browser.'));
      };
      img.src = url;
    });
  }

  function setImage(src) {
    try {
      UI.renderer.setImage(src);
      return true;
    } catch (err) {
      if (window.console) console.error(err);
      D.toast('Could not load the image: ' + errText(err), { kind: 'error' });
      return false;
    }
  }

  /**
   * The Studio in a browser opens on a sample photo when it is hosted with one (npm run photopea
   * copies photopea/sample/ next to index.html): sample/sample.json names the file and says whose
   * it is and under which license ({ file, title, author, source, license, licenseUrl }), and the
   * viewer shows that credit while the photo is open. The photo is shown as it is, never altered
   * before it is shown. Resolves true when the photo is open; false (nothing changed) when there
   * is no such file, as in the plugins and a local copy, which then paint the sample street.
   */
  var SAMPLE_MANIFEST = 'sample/sample.json';
  function loadSamplePhoto() {
    if (UI.host.kind !== 'browser' || typeof fetch !== 'function' || !/^https?:$/.test(location.protocol)) return Promise.resolve(false);
    var https = function (u) { return typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : null; };
    return fetch(SAMPLE_MANIFEST, { cache: 'no-cache' }).then(function (res) {
      return res.ok ? res.json() : null;
    }).then(function (m) {
      if (!m || typeof m.file !== 'string' || !/^[\w.-]+\.(jpe?g|png|webp)$/i.test(m.file) || !m.title || !m.author || !m.license) return false;
      var credit = { title: String(m.title), author: String(m.author), source: https(m.source), license: String(m.license), licenseUrl: https(m.licenseUrl) };
      return fetch(new URL(m.file, new URL(SAMPLE_MANIFEST, location.href)).href).then(function (res) {
        return res.ok ? res.blob() : null;
      }).then(function (blob) {
        return blob ? decodeImage(blob) : null;
      }).then(function (img) {
        if (!img) return false;
        return setImage({ width: img.width, height: img.height, data: img.data, drawable: img.canvas, name: credit.title, keepFull: true, credit: credit });
      });
    }).catch(function () { return false; });
  }

  A.loadSample = function () {
    UI.viewer.setLoading('Opening the sample…');
    loadSamplePhoto().then(function (opened) {
      if (opened) updateHostInfo();
      else paintSample();
    });
  };

  function paintSample() {
    UI.viewer.setLoading('Painting the sample scene…');
    setTimeout(function () {
      var s;
      try { s = generateSample(1600, 900); } catch (err) {
        D.toast('Could not create the sample image: ' + errText(err), { kind: 'error' });
        return;
      }
      setImage({ width: s.width, height: s.height, data: s.data, drawable: s.canvas, name: SAMPLE_NAME, keepFull: true });
      updateHostInfo();
    }, 16);
  }

  A.openImageFile = function (file) {
    if (UI.host.kind !== 'browser') {
      D.toast(UI.host.kind === 'photopea' ? 'In Photopea the image comes from the open document: Reload reads it again.'
        : UI.host.kind === 'blender' ? 'In Blender the image is the frame rendered for the ChimeraFX node: Re-render renders it again.'
          : UI.host.kind === 'craft' ? (UI.host.craft.isFile() ? 'ChimeraFX Studio is editing ' + hostName() + ': Reload reads it again.'
            : 'In ' + hostName() + ' the image comes from the active layer: Reload reads it again.')
          : 'In Photoshop the image comes from the active layer.', { kind: 'info' });
      return Promise.resolve(false);
    }
    UI.viewer.setLoading('Opening ' + (file.name || 'image') + '…');
    return decodeImage(file).then(function (img) {
      var ok = setImage({ width: img.width, height: img.height, data: img.data, drawable: img.canvas, name: file.name || 'Pasted image', keepFull: true });
      updateHostInfo();
      if (ok && img.scaled) {
        D.toast('Large image: working at ' + img.width + ' × ' + img.height + ' (from ' + img.originalWidth + ' × ' + img.originalHeight + ').', { kind: 'warn' });
      }
      return ok;
    }, function (err) {
      UI.viewer.setLoading(null);
      D.toast(errText(err), { kind: 'error' });
      return false;
    });
  };

  A.openImage = function () {
    if (UI.host.kind !== 'browser') return;
    UI.host.openFile({ accept: ['image/*', '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.tif', '.tiff', '.heic'], raw: true }).then(function (f) {
      if (f && f.file) A.openImageFile(f.file);
    });
  };

  function encodeBlob(res, mime, quality) {
    return new Promise(function (resolve, reject) {
      var c = document.createElement('canvas');
      c.width = res.width; c.height = res.height;
      var id;
      try { id = new ImageData(res.data, res.width, res.height); } catch (e) { id = UI.renderer.makeImageData(res.width, res.height); id.data.set(res.data); }
      var ctx = c.getContext('2d');
      ctx.putImageData(id, 0, 0);
      var out = c;
      if (mime === 'image/jpeg' && S.image && S.image.hasAlpha) {
        out = document.createElement('canvas');
        out.width = res.width; out.height = res.height;
        var octx = out.getContext('2d');
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, res.width, res.height);
        octx.drawImage(c, 0, 0);
      }
      if (out.toBlob) {
        out.toBlob(function (b) { if (b) resolve(b); else reject(new Error('The browser could not encode the image.')); }, mime, quality);
      } else {
        try {
          var url = out.toDataURL(mime, quality), bin = atob(url.split(',')[1]), arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: mime }));
        } catch (err) { reject(err); }
      }
    });
  }

  function baseName(name) { return String(name || 'image').replace(/\.[a-z0-9]+$/i, ''); }

  A.exportImage = function (format) {
    if (!UI.renderer.canExportFull()) {
      D.toast('There is no full-resolution image to export.', { kind: 'warn' });
      return;
    }
    var jpeg = format === 'jpeg';
    var mime = jpeg ? 'image/jpeg' : 'image/png', ext = jpeg ? 'jpg' : 'png';
    var src = UI.renderer.source;
    var busy = showBusy({ title: 'Exporting ' + ext.toUpperCase(), text: 'Rendering ' + src.width + ' × ' + src.height + '…', cancellable: true });
    var task = UI.renderer.exportFull(S.clone(S.look), {
      onProgress: function (f, label) { busy.update((label || 'Rendering') + '… ' + Math.round(f * 100) + '%', f); }
    });
    busy.onCancel(task.cancel);
    var t0 = D.now();
    task.promise.then(function (res) {
      busy.update('Encoding ' + ext.toUpperCase() + '…', 0.97);
      return new Promise(function (r) { setTimeout(r, 20); }).then(function () { return encodeBlob(res, mime, 0.92); });
    }).then(function (blob) {
      busy.close();
      var name = D.slug(baseName(src.name) + ' - ' + S.look.name, 'chimerafx') + '.' + ext;
      return UI.host.saveFile({ name: name, blob: blob, mime: mime }).then(function (ok) {
        if (ok) D.toast('Exported ' + name + ' (' + src.width + ' × ' + src.height + ', ' + ((D.now() - t0) / 1000).toFixed(1) + ' s)', { kind: 'ok' });
      });
    }).catch(function (err) {
      busy.close();
      if (err && err.cancelled) D.toast('Export cancelled.');
      else D.toast('Export failed: ' + errText(err), { kind: 'error' });
    });
  };

  // ===========================================================================
  // Look files
  // ===========================================================================
  function cleanCopy(look) {
    var copy = S.clone(look);
    delete copy.userLookId; delete copy.savedAt; delete copy.id;
    return copy;
  }

  /**
   * Look file extensions: the one looks are saved with, then legacy ones that still open (never
   * listed in visible text: the drop overlay and the toast below name only the current one).
   */
  function lookExts() { return [LS.look.FILE_EXT].concat(LS.look.LEGACY_FILE_EXTS); }
  var PACK_EXT = '.cfxlooks'; // My Looks › Export all looks… (UI.presets)
  /** What the open dialog (and Photoshop's file picker) accepts for Import look…: looks, .json, look packs. */
  function lookAccept() { return lookExts().concat(['.json', PACK_EXT]); }
  function isLookFileName(name) {
    var n = String(name || '').toLowerCase();
    return lookAccept().some(function (ext) { return n.slice(-ext.length) === ext; });
  }
  A.lookAccept = lookAccept;
  /** True for parsed JSON that holds several looks (a look pack, a plain list): those go to My Looks. */
  function isPackData(data) { return !!(UI.presets && typeof UI.presets.isPack === 'function' && UI.presets.isPack(data)); }
  /** The format version of a look (in a format this build knows) when it is newer than this build's, else 0. */
  function newerFormat(data) {
    if (!data || typeof data !== 'object' || !LS.look.isKnownFormat(data.format)) return 0;
    var v = Number(data.version);
    return isFinite(v) && v > LS.look.VERSION ? v : 0;
  }
  /** A look: version 2 (passes[]) or version 1 (tools[]), in a format this build reads. */
  function isLookData(data) {
    return !!data && typeof data === 'object' && (Array.isArray(data.passes) || Array.isArray(data.tools)) && LS.look.isKnownFormat(data.format);
  }
  /** Why a look file's data can't be imported, for the toast. */
  function notALook(label, data) {
    var v = newerFormat(data);
    return v ? label + ' was made with a newer ChimeraFX (format ' + v + '): this version can’t read it.' : label + ' is not a ChimeraFX look.';
  }

  /**
   * Imports a look file's text: a look is loaded (one undo step); a look pack or a plain list of
   * looks goes to My Looks (UI.presets.importText, which toasts its summary). Returns true when
   * the text was taken.
   */
  A.importLookText = function (text, name) {
    var data, label = '“' + (name || 'File') + '”';
    try { data = JSON.parse(text); } catch (e) {
      D.toast(label + ' is not a valid look file.', { kind: 'error' });
      return false;
    }
    if (isPackData(data)) { UI.presets.importText(text, name); return true; }
    if (!isLookData(data)) { D.toast(notALook(label, data), { kind: 'error' }); return false; }
    var newer = newerFormat(data), warnings;
    // Built-ins this build has go back to bare references: the copies an exported file
    // carries stay out of My Looks, the session, the undo history and the document.
    if (UI.luts && typeof UI.luts.compactLook === 'function') data = UI.luts.compactLook(data);
    try { warnings = S.setLook(data, { label: 'Import look' }); } catch (err) {
      D.toast('Could not import the look: ' + errText(err), { kind: 'error' });
      return false;
    }
    var notes = (warnings || []).slice();
    // A newer look reads as far as this build can: what it doesn't know is gone.
    if (newer) notes.unshift('made with a newer ChimeraFX (format ' + newer + '): some settings may be missing');
    D.toast('Imported “' + S.look.name + '”' + (notes.length ? ' — ' + notes.join('; ') : ''), { kind: notes.length ? 'warn' : 'ok' });
    return true;
  };

  /**
   * Pasted text (outside text fields, without a file): a .cube LUT (it has a LUT_3D_SIZE line, or
   * LUT_1D_SIZE: the LUT tool takes 1D cubes too) is added as a LUT tool; a look pack or a plain
   * list of looks goes to My Looks; a look (a format this build knows, or no format but passes /
   * tools) is imported; anything else gets a toast saying what the clipboard can hold.
   * Returns 'lut' | 'pack' | 'look' | null.
   */
  A.pasteText = function (text) {
    text = String(text || '');
    if (/^\s*LUT_[13]D_SIZE\s+\d+/m.test(text)) { A.addLutFromText(text, 'Pasted LUT'); return 'lut'; }
    var data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (data && typeof data === 'object') {
      if (isPackData(data)) { UI.presets.importText(text, 'Clipboard'); return 'pack'; }
      var fmt = typeof data.format === 'string' && data.format ? data.format : '';
      if (fmt ? LS.look.isKnownFormat(fmt) : (Array.isArray(data.passes) || Array.isArray(data.tools))) {
        A.importLookText(text, 'Clipboard');
        return 'look';
      }
    }
    D.toast('The clipboard doesn’t hold an image, a look, a look pack or a .cube LUT.', { kind: 'warn' });
    return null;
  };

  A.importLook = function () {
    UI.host.openFile({ accept: lookAccept() }).then(function (f) {
      if (f) A.importLookText(f.text || '', f.name);
    }, function (err) { D.toast('Could not open the file: ' + errText(err), { kind: 'error' }); });
  };

  /** Export look… and Export .cube refuse an empty look the way Save does (its toast); true when refused. */
  function refuseEmpty() {
    return !!(UI.presets && typeof UI.presets.refuseEmpty === 'function' && UI.presets.refuseEmpty());
  }

  A.exportLook = function () {
    if (refuseEmpty()) return;
    var name = D.slug(S.look.name, 'look') + LS.look.FILE_EXT;
    var look = cleanCopy(S.look);
    // Built-in LUTs travel with a baked 33³ copy, so the file renders in any ChimeraFX build.
    if (UI.luts && typeof UI.luts.portableLook === 'function') look = UI.luts.portableLook(look, 33);
    UI.host.saveFile({ name: name, text: LS.look.stringify(look), mime: 'application/json' }).then(function (ok) {
      if (ok) D.toast('Exported ' + name, { kind: 'ok' });
    }, function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
  };

  /**
   * The tools a .cube can't hold, as the engine reports them ('Glow', 'Pass name: Glow',
   * 'Top: Letterbox'), without duplicates. A 2-point bake gives the same list as the real one, instantly.
   */
  function cubeSkipped(look) {
    var out = [];
    (LS.lookToCube(look, 2).skipped || []).forEach(function (s) { if (out.indexOf(s) < 0) out.push(s); });
    return out;
  }

  A.exportCube = function (size) {
    if (refuseEmpty()) return;
    var look = cleanCopy(S.look), skipped;
    try { skipped = cubeSkipped(look); } catch (err) {
      D.toast('Could not bake the LUT: ' + errText(err), { kind: 'error' });
      return;
    }
    var ask = skipped.length
      ? D.confirm({
        title: 'Export .cube (' + size + ')',
        text: 'A LUT can only hold color changes. These tools work on pixels and position, so they will not be in the .cube: ' + skipped.join(', ') + '.',
        okLabel: 'Export anyway'
      })
      : Promise.resolve(true);
    ask.then(function (ok) {
      if (!ok) return;
      var res;
      try { res = LS.lookToCube(look, size); } catch (err) {
        D.toast('Could not bake the LUT: ' + errText(err), { kind: 'error' });
        return;
      }
      var name = D.slug(look.name, 'look') + '_' + size + '.cube';
      var pct = Math.round(look.strength * 100);
      UI.host.saveFile({ name: name, text: LS.lut.serializeCube(res.cube), mime: 'text/plain' }).then(function (saved) {
        if (!saved) return;
        // With tools in Top the strength is baked into the LUT (Top sits above the faded look);
        // otherwise the LUT is the look at 100% and the app's own amount carries the strength
        // (Color Lookup's opacity, Lumetri's Intensity in After Effects, Mix in Final Cut Pro).
        var amount = look.strength < 1 && !res.strengthBaked, included = look.strength < 1 && res.strengthBaked;
        var text = 'Exported ' + name + (amount ? '. It’s the look at 100%: set the LUT’s amount to ' + pct + '% (Color Lookup opacity, Lumetri Intensity or Mix).'
          : included ? '. Strength ' + pct + '% is included (the look has tools in Top): keep the LUT at 100%.' : '');
        D.toast(text, { kind: amount ? 'warn' : 'ok', timeout: amount || included ? 8000 : 3500 });
      }, function (err) { D.toast('Export failed: ' + errText(err), { kind: 'error' }); });
    });
  };

  /**
   * A dropped or pasted .cube, checked and packed the way the LUT field does it (range 'auto':
   * values outside 0…1 survive): { value, title }. Throws with a readable message.
   */
  function lutFromText(text, fileName) {
    var field = UI.widgets && UI.widgets.lutField;
    if (field && typeof field.fromText === 'function') return field.fromText(text, fileName);
    var cube = LS.lut.parseCube(text);
    return { value: LS.lut.packCube(cube, { range: 'auto' }), title: cube.title || baseName(fileName || 'LUT') };
  }

  A.addLutFromText = function (text, fileName) {
    var def = LS.getTool('lut');
    if (!def) { D.toast('The LUT tool is not available in this build.', { kind: 'warn' }); return; }
    var parsed;
    try { parsed = lutFromText(text, fileName); } catch (err) {
      D.toast('Could not read ' + (fileName || 'the .cube file') + ': ' + errText(err), { kind: 'error' });
      return;
    }
    var spec = S.findSpec(def, 'lut') || def.params.filter(function (p) { return p.type === 'lut'; })[0];
    if (!spec) return;
    var params = {};
    params[spec.key] = parsed.value;
    var nameSpec = S.findSpec(def, 'name');
    if (nameSpec && nameSpec.type === 'text') params.name = parsed.title || baseName(fileName || 'LUT');
    var sel = S.selectedTool();
    var stage = sel && LS.stageAllows(def, sel.stage) ? sel.stage : def.defaultStage; // a selected Top tool: into Top
    S.addTool('lut', stage, undefined, params);
    S.emit('showControls');
    D.toast('Added LUT “' + (parsed.title || fileName || 'LUT') + '”', { kind: 'ok' });
  };

  A.newLook = function () {
    S.setLook(LS.look.create('Untitled Look'), { label: 'New look' });
  };

  A.renameLook = function () { startRename(); };

  // ===========================================================================
  // Photoshop actions
  // ===========================================================================
  // The plugin closes this window as soon as it gets cfx:apply. If the page is still alive
  // and nothing was heard from Photoshop for a while, give the controls back to the user.
  var APPLY_TIMEOUT_MS = 20000;
  var applyTimer = null;
  function endApply() {
    if (applyTimer) { clearTimeout(applyTimer); applyTimer = null; }
    if (applyBusy) { applyBusy.close(); applyBusy = null; }
  }
  function armApplyTimeout() {
    if (applyTimer) clearTimeout(applyTimer);
    // A Craft app's Apply renders the whole image first (seconds to minutes on a large one):
    // its own request times out after 5 minutes, so the watchdog only follows that.
    var ms = UI.host.kind === 'craft' ? 330000 : APPLY_TIMEOUT_MS;
    applyTimer = setTimeout(function () {
      applyTimer = null;
      if (!applyBusy) return;
      endApply();
      D.toast(UI.host.kind === 'photopea' ? 'Photopea did not confirm the Apply. Check its Layers panel, then try again.'
        : UI.host.kind === 'blender' ? 'Blender did not confirm the Apply yet. Check the ChimeraFX node, then try again.'
          : UI.host.kind === 'craft' ? hostName() + ' did not confirm the Apply. Check its Layers panel, then try again.'
            : 'Photoshop did not confirm the Apply. Try again, or press Cancel to close ChimeraFX Studio.', { kind: 'warn', timeout: 9000 });
    }, ms);
  }

  A.apply = function () {
    if (UI.host.kind === 'browser') { A.exportImage('png'); return; }
    if (applyBusy) return;
    // Until Photoshop's image and (for a re-edit) the stored look have arrived, Apply would
    // send the empty starting look and overwrite the layer with an unchanged copy.
    if (app && app.classList.contains('is-booting')) {
      D.toast('ChimeraFX Studio is still receiving the image from ' + hostName() + ' — try again in a moment.', { kind: 'warn' });
      return;
    }
    if (UI.host.kind === 'photopea') { applyInPhotopea(); return; }
    if (UI.host.kind === 'blender') { applyInBlender(); return; }
    if (UI.host.kind === 'craft') { applyInCraft(); return; }
    // After a failed handshake the Studio shows the sample scene, and for a re-edit it never
    // received the stored look: applying would overwrite the layer with the wrong look.
    if (bootFailed) {
      D.toast('The image from Photoshop did not arrive, so Apply is off. Press Cancel and open ChimeraFX Studio again.', { kind: 'error' });
      return;
    }
    applyBusy = showBusy({ title: 'Applying in Photoshop', text: 'Sending “' + S.look.name + '”…' });
    armApplyTimeout();
    // Strength becomes the layer opacity unless the plugin is configured to bake it in;
    // with "Passes as separate layers" it is an Original layer above the passes, at 100% − strength.
    var mode = UI.host.settings && UI.host.settings.strengthMode === 'bake' ? 'bake' : 'opacity';
    UI.host.apply(cleanCopy(S.look), { strengthMode: mode, passLayers: UI.host.passLayers() }).catch(function (err) {
      endApply();
      D.toast('Could not reach Photoshop: ' + errText(err), { kind: 'error' });
    });
  };

  // "Passes as separate layers" (Photoshop): the toggle beside Apply.
  var PASS_LAYERS_ON = 'Passes as separate layers: on. Apply makes one layer per pass, with its opacity and blend mode; ' +
    'below 100%, Strength is the original on a layer above them, and tools in Top get a layer on top.';
  var PASS_LAYERS_OFF = 'Passes as separate layers: off. Apply renders the whole look as one layer. ' +
    'Turn it on for one layer per pass, with its opacity and blend mode.';
  var APPLY_TITLE = 'Render the look on the layer in Photoshop';
  var APPLY_TITLE_LAYERS = 'Render the look in Photoshop as one layer per pass, with its opacity and blend mode';

  /** Shows the toggle as UI.host has the option (Photoshop only; dimmed, with the reason, in a 32-bit document). */
  function syncPassLayers() {
    var btn = passLayersBtn || document.getElementById('btn-pass-layers');
    if (!btn) return;
    var ps = UI.host.kind === 'photoshop';
    btn.hidden = !ps;
    if (!ps) return;
    var why = UI.host.passLayersBlocked(), on = UI.host.passLayers();
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.classList.toggle('is-on', on);
    if (why) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
    btn.setAttribute('title', why || (on ? PASS_LAYERS_ON : PASS_LAYERS_OFF));
    var apply = document.getElementById('btn-apply');
    if (apply) apply.setAttribute('title', on ? APPLY_TITLE_LAYERS : APPLY_TITLE);
  }

  /** Turns "Passes as separate layers" on or off for this window's Apply. Returns the new state. */
  A.setPassLayers = function (on) {
    var why = UI.host.passLayersBlocked();
    if (why) { D.toast(why, { kind: 'warn', timeout: 7000 }); syncPassLayers(); return false; }
    var now = UI.host.setPassLayers(!!on);
    syncPassLayers();
    // The passes panel's "Baked" tag depends on it.
    S.emit('applyOptions', { passLayers: now });
    return now;
  };

  A.cancel = function () {
    if (UI.host.kind !== 'photoshop') return;
    UI.host.cancel().catch(function (err) { D.toast('Could not reach Photoshop: ' + errText(err), { kind: 'error' }); });
  };

  // Esc in Photoshop. The Studio runs in a modal dialog that Esc closes like Cancel, which
  // discards what isn't applied. An Esc the page uses (a pick, a popup, a menu, a dialog, a
  // search, a rename) is default-prevented or stopped and never reaches onEscapeKey (it listens
  // on window, after every other handler); one that does reach it would close the window. With
  // unapplied changes it asks first: preventDefault keeps the dialog open (seen in Photoshop
  // 2026 with 0.2.0: an Esc the eyedropper used left the Studio open). Without changes, Esc
  // closes it as before. The window's own close button can't be asked about.
  var closeBaseline = null; // LS.look.fingerprint of the look this Studio session started from
  var closeAsking = false;
  /** Remembers the current look as the one Esc may close without asking (at init). */
  A.markCloseBaseline = function () {
    try { closeBaseline = LS.look.fingerprint(S.look); } catch (err) { closeBaseline = null; }
  };
  /** True when the look renders differently from the one the session started from (names don't count). */
  A.hasUnappliedChanges = function () {
    if (closeBaseline === null) return false;
    try { return LS.look.fingerprint(S.look) !== closeBaseline; } catch (err) { return true; }
  };
  /**
   * An Esc that nothing in the page used (Photoshop only). Returns true when it kept the
   * Studio open: during an Apply, or to ask "Close without applying?" when there are changes.
   */
  A.onEscape = function (e) {
    if (UI.host.kind !== 'photoshop') return false;
    if (applyBusy) { e.preventDefault(); return true; } // never close while an Apply is on its way
    if (!A.hasUnappliedChanges()) return false;         // nothing to lose: Esc closes like Cancel
    e.preventDefault();
    if (closeAsking) return true;
    closeAsking = true;
    // danger: no primary button, so the focus starts on "Keep editing" and Enter keeps editing;
    // Esc in the dialog keeps editing too.
    D.confirm({
      title: 'Close without applying?',
      text: 'Your changes to “' + S.look.name + '” aren’t applied to the layer. Save look keeps a copy in My Looks.',
      cancelLabel: 'Keep editing',
      okLabel: 'Close without applying',
      danger: true
    }).then(function (ok) { closeAsking = false; if (ok) A.cancel(); }, function () { closeAsking = false; });
    return true;
  };
  /** window keydown (bubble), registered at boot. */
  A.onEscapeKey = function (e) {
    if ((e.key === 'Escape' || e.key === 'Esc') && !e.defaultPrevented && !D.modalOpen()) A.onEscape(e);
  };

  // ===========================================================================
  // Photopea actions (docs/PHOTOPEA.md): the Studio stays open next to the document, so
  // Apply can run again (one layer per pass) and Reload reads the image again.
  // ===========================================================================
  function applyInPhotopea() {
    applyBusy = showBusy({ title: 'Applying in Photopea', text: 'Rendering “' + S.look.name + '”…', cancellable: true });
    applyBusy.onCancel(function () { UI.host.cancel(); });
    armApplyTimeout();
    // Progress and the final "Added …" message arrive through UI.host.onStatus (onHostStatus).
    var mode = UI.host.settings && UI.host.settings.strengthMode === 'bake' ? 'bake' : 'opacity';
    UI.host.apply(cleanCopy(S.look), { strengthMode: mode }).catch(function (err) {
      endApply();
      if (err && err.cancelled) D.toast('Apply cancelled.');
      else D.toast('Apply failed: ' + errText(err), { kind: 'error', timeout: 9000 });
    });
  }

  // ===========================================================================
  // Blender actions (docs/BLENDER.md): the Studio is a browser window next to Blender. Apply
  // sends the look to the ChimeraFX node, which renders it there; the window stays open, so
  // the look can be tuned and applied again. Re-render renders the node's frame again.
  // ===========================================================================
  function applyInBlender() {
    applyBusy = showBusy({ title: 'Applying in Blender', text: 'Sending “' + S.look.name + '”…' });
    armApplyTimeout();
    // Blender's answer arrives through UI.host.onStatus (onHostStatus) and ends the Apply.
    UI.host.apply(cleanCopy(S.look), {}).catch(function (err) {
      endApply();
      D.toast('Apply failed: ' + errText(err), { kind: 'error', timeout: 9000 });
    });
  }

  // ===========================================================================
  // Craft apps (docs/CRAFT.md): the Studio is a browser window next to PhotoCraft (…), served by
  // the ChimeraFX bridge. Apply renders the look at full size in the bridge and adds it to the
  // document as a layer; the window stays open, and Reload reads the active layer again.
  // ===========================================================================
  function applyInCraft() {
    applyBusy = showBusy({ title: (UI.host.craft.isFile() ? 'Writing to ' : 'Applying in ') + hostName(), text: 'Rendering “' + S.look.name + '” at full size…' });
    armApplyTimeout();
    // The bridge's answer arrives through UI.host.onStatus (onHostStatus) and ends the Apply.
    UI.host.apply(cleanCopy(S.look), { strengthMode: 'opacity' }).catch(function (err) {
      endApply();
      D.toast('Apply failed: ' + errText(err), { kind: 'error', timeout: 12000 });
    });
  }

  var reloading = false;
  /**
   * Photopea: reads the active document (or layer) again and shows it. Blender: renders the node's
   * frame again. Craft apps: reads the active layer again.
   */
  A.reloadFromHost = function () {
    var kind = UI.host.kind;
    if ((kind !== 'photopea' && kind !== 'blender' && kind !== 'craft') || reloading) return;
    if (applyBusy) { D.toast('Wait until the Apply has finished.', { kind: 'warn' }); return; }
    reloading = true;
    UI.host.reload().then(function (res) {
      reloading = false;
      S.info = res.info || null;
      var info = res.info || {};
      if (res.image && res.image.data) {
        setImage({
          width: res.image.width, height: res.image.height, data: res.image.data, name: info.layerName || info.docName || 'Image',
          sourceWidth: info.width || res.image.width, sourceHeight: info.height || res.image.height,
          keepFull: !!res.image.full, clipToSource: !!info.clipToSource
        });
      } else {
        UI.viewer.setLoading(null);
        D.toast(kind === 'blender' ? 'Blender sent no image. Check the ChimeraFX node in Blender’s compositor, then try Re-render.'
          : kind === 'craft' ? hostName() + ' sent no image. Open an image there and select a layer, then click Reload.'
            : 'No document is open in Photopea. Open an image there, then click Reload.', { kind: 'warn' });
      }
      updateHostInfo();
    }, function (err) {
      reloading = false;
      UI.viewer.setLoading(null);
      D.toast(errText(err), { kind: 'error', timeout: 9000 });
    });
  };

  var statusTimer = null;
  function onHostStatus(s) {
    if (!s) return;
    if (s.phase === 'init') {
      if (s.busy && s.text) UI.viewer.setLoading(s.text, s.progress);
      return;
    }
    if (applyBusy) {
      if (s.busy) { applyBusy.update(s.text, s.progress); armApplyTimeout(); return; }
      endApply();
      if (s.text) D.toast(s.text, { kind: 'info', timeout: 6000 });
      return;
    }
    if (!statusPill) return;
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
    statusPill.classList.toggle('is-busy', !!s.busy);
    var st = D.$('.status-text', statusPill);
    if (st) st.textContent = s.text || '';
    statusPill.style.display = s.text ? '' : 'none';
    if (!s.busy && s.text) statusTimer = setTimeout(function () { statusPill.style.display = 'none'; }, 5000);
  }

  // ===========================================================================
  // Toolbar
  // ===========================================================================
  function startRename() {
    if (!lookNameBtn || lookNameBtn.classList.contains('is-editing')) return;
    var input = h('input', { type: 'text', class: 'field look-name-input', value: S.look.name, maxlength: '120', spellcheck: 'false', 'aria-label': 'Look name' });
    lookNameBtn.classList.add('is-editing');
    lookNameBtn.parentNode.insertBefore(input, lookNameBtn);
    input.focus();
    input.select();
    var done = false;
    // refocus: Enter and Esc give focus back to the name; a blur (a click elsewhere) commits and
    // leaves focus where the user clicked, so that click (into the search, say) isn't lost.
    function finish(commit, refocus) {
      if (done) return;
      done = true;
      var v = input.value.trim();
      D.remove(input);
      lookNameBtn.classList.remove('is-editing');
      if (commit && v) S.renameLook(v);
      if (refocus) lookNameBtn.focus();
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false, true); }
    });
    input.addEventListener('blur', function () { finish(true, false); });
  }

  function updateLookName() {
    if (lookNameText) {
      lookNameText.textContent = S.look.name;
      lookNameBtn.setAttribute('title', 'Rename look — ' + S.look.name);
    }
    document.title = S.look.name + ' — ChimeraFX Studio';
  }

  function updateHistory(info) {
    info = info || S.historyInfo();
    undoBtn.disabled = !info.canUndo;
    redoBtn.disabled = !info.canRedo;
    undoBtn.setAttribute('title', (info.canUndo ? 'Undo ' + info.undoLabel : 'Undo') + '  (' + MOD + 'Z)');
    redoBtn.setAttribute('title', (info.canRedo ? 'Redo ' + info.redoLabel : 'Redo') + '  (' + SHIFT + MOD + 'Z)');
  }

  function updateHostInfo() {
    if (!hostInfo) return;
    var info = S.info || {};
    D.empty(hostInfo);
    if (UI.host.kind !== 'browser') {
      var parts = [info.docName, info.layerName].filter(Boolean).join(' › ');
      var size = info.width && info.height ? info.width + ' × ' + info.height : '';
      hostInfo.appendChild(h('span', { class: 'host-doc', title: parts }, parts || (UI.host.kind === 'photopea' ? 'Photopea: no document'
        : UI.host.kind === 'craft' ? hostName() + ': no document' : hostName())));
      if (size) hostInfo.appendChild(h('span', { class: 'host-size' }, size + (info.bitDepth ? ' · ' + info.bitDepth + '-bit' : '')));
      if (info.reedit) {
        hostInfo.appendChild(h('span', { class: 'host-mock', title: UI.host.kind === 'blender' ? 'Editing the look stored in this ChimeraFX node'
          : 'Editing the look stored on this ChimeraFX layer' }, 're-edit'));
      }
      if (info.preview) hostInfo.appendChild(h('span', { class: 'host-mock', title: 'Blender rendered this frame at preview quality; Apply renders the look on the node at full size' }, String(info.preview)));
      if (UI.host.isMock) hostInfo.appendChild(h('span', { class: 'host-mock', title: 'No plugin connected: the built-in mock host answers.' }, 'mock'));
    } else if (S.image) {
      hostInfo.appendChild(h('span', { class: 'host-doc', title: S.image.name }, S.image.name));
      hostInfo.appendChild(h('span', { class: 'host-size' }, S.image.width + ' × ' + S.image.height));
    }
  }

  function lookMenuItems() {
    var ps = UI.host.kind !== 'browser'; // Photoshop or Photopea: the image comes from the host
    var items = [
      { label: 'New look', icon: 'plus', onSelect: A.newLook },
      { label: 'Rename…', icon: 'edit', onSelect: function () { setTimeout(startRename, 0); } },
      { label: 'Save to My Looks…', icon: 'save', hint: MOD + 'S', onSelect: function () { UI.presets.saveCurrent(); } },
      { separator: true },
      { label: 'Import look…', icon: 'import', hint: [LS.look.FILE_EXT, PACK_EXT, '.json'].join(' '), onSelect: A.importLook },
      { label: 'Export look…', icon: 'export', onSelect: A.exportLook },
      { separator: true },
      { label: 'Export .cube (33)…', icon: 'lut', onSelect: function () { A.exportCube(33); } },
      { label: 'Export .cube (65)…', icon: 'lut', onSelect: function () { A.exportCube(65); } }
    ];
    var last = ps && UI.host.settings ? UI.host.settings.lastLook : null;
    if (last && typeof last === 'object' && (Array.isArray(last.passes) || Array.isArray(last.tools))) {
      items.splice(3, 0, {
        label: 'Load last applied look' + (last.name ? ' (“' + last.name + '”)' : ''), icon: 'reset',
        onSelect: function () {
          var w = S.setLook(last, { label: 'Load last applied look' });
          if (w && w.length) D.toast(w.join(' · '), { kind: 'warn' });
        }
      });
    }
    if (UI.host.kind === 'blender') {
      items.push({ separator: true });
      items.push({ label: 'Re-render in Blender', icon: 'reset', title: 'Render the node’s frame again in Blender (preview samples and size) and show it', onSelect: A.reloadFromHost });
    }
    if (UI.host.kind === 'craft') {
      items.push({ separator: true });
      items.push(UI.host.craft.isFile()
        ? { label: 'Reload the file', icon: 'reset', title: 'Read the file again (after another app changed it)', onSelect: A.reloadFromHost }
        : { label: 'Reload from ' + hostName(), icon: 'reset', title: 'Read the active layer again (after switching documents or layers, or editing them)', onSelect: A.reloadFromHost });
    }
    if (UI.host.kind === 'photopea') {
      items.push({ separator: true });
      items.push({ label: 'Reload from Photopea', icon: 'reset', onSelect: A.reloadFromHost });
      items.push({
        label: 'Use all visible layers', checked: UI.host.photopea.allLayers(),
        title: 'Read everything visible instead of the active layer (also when a pixel layer is selected)',
        onSelect: function () { UI.host.photopea.setAllLayers(!UI.host.photopea.allLayers()); A.reloadFromHost(); }
      });
    }
    if (!ps) {
      items.push({ separator: true });
      items.push({ label: 'Open image…', icon: 'image', hint: MOD + 'O', onSelect: A.openImage });
      items.push({ label: 'Use sample image', icon: 'sun', onSelect: A.loadSample });
      items.push({ label: 'Export PNG…', icon: 'download', hint: SHIFT + MOD + 'E', onSelect: function () { A.exportImage('png'); } });
      items.push({ label: 'Export JPEG…', icon: 'download', onSelect: function () { A.exportImage('jpeg'); } });
    }
    return items;
  }

  function bind(id, fn) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
    return el;
  }

  /** Photopea: Apply adds a layer and the panel stays open; a plugin can't close it, so Cancel becomes Reload. */
  function photopeaButtons() {
    var apply = document.getElementById('btn-apply'), cancel = document.getElementById('btn-cancel');
    if (apply) {
      apply.setAttribute('title', 'Render the look at full resolution and add it to the Photopea document as a new layer (Strength becomes its opacity)');
      var label = D.$('.btn-label', apply);
      if (label) label.textContent = 'Apply to Photopea';
    }
    if (cancel) {
      cancel.textContent = 'Reload';
      cancel.setAttribute('title', 'Read the image from Photopea again (after switching documents or layers, or editing them)');
    }
  }

  /** Blender: Apply renders the look on the ChimeraFX node and the window stays open, so Cancel becomes Re-render. */
  function blenderButtons() {
    var apply = document.getElementById('btn-apply'), cancel = document.getElementById('btn-cancel');
    if (apply) {
      apply.setAttribute('title', 'Store the look in the ChimeraFX node and render it there at full size');
      var label = D.$('.btn-label', apply);
      if (label) label.textContent = 'Apply to Blender';
    }
    if (cancel) {
      cancel.textContent = 'Re-render';
      cancel.setAttribute('title', 'Render the node’s frame again in Blender (after moving the camera, changing the scene or the nodes before ChimeraFX)');
    }
  }

  /** Craft apps: Apply adds a layer and the window stays open, so Cancel becomes Reload (as in Photopea). */
  function craftButtons() {
    var apply = document.getElementById('btn-apply'), cancel = document.getElementById('btn-cancel');
    if (UI.host.craft.isFile()) {
      // An image file (LightCraft's Edit in Other Editor, linked images…): Apply writes into it.
      if (apply) {
        apply.setAttribute('title', 'Render the look at full resolution and write it into the file (Strength is mixed in); the app that opened the file reads it back');
        var fileLabel = D.$('.btn-label', apply);
        if (fileLabel) fileLabel.textContent = 'Apply to File';
      }
      if (cancel) {
        cancel.textContent = 'Reload';
        cancel.setAttribute('title', 'Read the file again (after another app changed it)');
      }
      return;
    }
    if (apply) {
      apply.setAttribute('title', 'Render the look at full resolution and add it to the ' + hostName() + ' document as a new layer, clipped to the layer (Strength becomes its opacity)');
      var label = D.$('.btn-label', apply);
      if (label) label.textContent = 'Apply to ' + hostName();
    }
    if (cancel) {
      cancel.textContent = 'Reload';
      cancel.setAttribute('title', 'Read the active layer from ' + hostName() + ' again (after switching documents or layers, or editing them)');
    }
  }

  function setupToolbar() {
    var ps = UI.host.kind !== 'browser'; // Photoshop or Photopea: Cancel and Apply instead of Open and Export
    lookNameBtn = document.getElementById('look-name');
    lookNameText = D.$('.look-name-text', lookNameBtn);
    undoBtn = bind('btn-undo', function () { S.undo(); });
    redoBtn = bind('btn-redo', function () { S.redo(); });
    zoomLabel = document.getElementById('zoom-label');
    hostInfo = document.getElementById('host-info');
    statusPill = document.getElementById('status-pill');
    scopesBtn = bind('btn-scopes', function () { A.toggleScopes(); });
    lookNameBtn.addEventListener('click', startRename);
    var lookMenuBtn = bind('btn-look-menu', function () { D.menu(lookMenuBtn, lookMenuItems()); });
    bind('btn-fit', function () { S.requestZoom('fit'); });
    bind('btn-100', function () { S.requestZoom(1); });
    bind('btn-open', A.openImage);
    var exportBtn = bind('btn-export', function () {
      D.menu(exportBtn, [
        { label: 'Export PNG…', icon: 'download', hint: SHIFT + MOD + 'E', onSelect: function () { A.exportImage('png'); } },
        { label: 'Export JPEG…', icon: 'download', onSelect: function () { A.exportImage('jpeg'); } },
        { separator: true },
        { label: 'Export look…', icon: 'export', onSelect: A.exportLook },
        { label: 'Export .cube (33)…', icon: 'lut', onSelect: function () { A.exportCube(33); } },
        { label: 'Export .cube (65)…', icon: 'lut', onSelect: function () { A.exportCube(65); } }
      ], { align: 'right' });
    });
    bind('btn-apply', A.apply);
    passLayersBtn = bind('btn-pass-layers', function () { A.setPassLayers(!UI.host.passLayers()); });
    bind('btn-cancel', function () { if (UI.host.kind === 'photopea' || UI.host.kind === 'blender' || UI.host.kind === 'craft') A.reloadFromHost(); else A.cancel(); });
    bind('btn-left-panel', function () { leftUserSet = true; setPanel('left', !leftOpen); });
    bind('btn-right-panel', function () { setPanel('right', !rightOpen); });
    bind('btn-left-close', function () { leftUserSet = true; setPanel('left', false); });

    viewSeg = D.segmented([
      { value: 'before', label: 'Before', title: 'Show the original (hold \\ to peek)' },
      { value: 'split', label: 'Split', title: 'Split view — drag the divider' },
      { value: 'after', label: 'After', title: 'Show the look' }
    ], S.viewMode, function (v) { S.setViewMode(v); }, { label: 'View mode', className: 'seg-view' });
    document.getElementById('view-mode').appendChild(viewSeg.el);

    app.classList.toggle('is-ps', ps);
    app.classList.toggle('is-browser', !ps);
    app.classList.toggle('is-photopea', UI.host.kind === 'photopea');
    app.classList.toggle('is-blender', UI.host.kind === 'blender');
    app.classList.toggle('is-craft', UI.host.kind === 'craft');
    if (UI.host.kind === 'photopea') photopeaButtons();
    if (UI.host.kind === 'blender') blenderButtons();
    if (UI.host.kind === 'craft') craftButtons();

    S.on('history', updateHistory);
    S.on('view', function () { viewSeg.set(S.viewMode); app.classList.toggle('is-holding-before', S.holdBefore); });
    S.on('zoom', function (z) {
      zoomLabel.textContent = z.percent + '%';
      zoomLabel.setAttribute('title', z.fit ? 'Fit to view' : 'Zoom ' + z.percent + '% (preview pixels)');
      var fitBtn = document.getElementById('btn-fit'), oneBtn = document.getElementById('btn-100');
      if (fitBtn) fitBtn.classList.toggle('is-on', !!z.fit);
      if (oneBtn) oneBtn.classList.toggle('is-on', !z.fit && Math.abs(z.zoom - 1) < 0.001);
    });
    S.on('look', function (e) { if (e && (e.kind === 'replace' || e.kind === 'meta')) updateLookName(); });
    S.on('image', updateHostInfo);
    updateHistory();
    updateLookName();
  }

  // ===========================================================================
  // Panels + tabs
  // ===========================================================================
  function setPanel(side, open) {
    if (side === 'left') leftOpen = open; else rightOpen = open;
    app.classList.toggle(side + '-collapsed', !open);
    var btn = document.getElementById(side === 'left' ? 'btn-left-panel' : 'btn-right-panel');
    if (btn) btn.setAttribute('aria-pressed', open ? 'true' : 'false');
    fitPanelWidths(); // the other panel's room changed
    if (side === 'right') setTimeout(function () { UI.controls.relayout(); }, 220);
  }

  // ===========================================================================
  // Panel widths: a handle on each side panel's inner edge
  // ===========================================================================
  /**
   * The side panels are --left-w / --right-w wide (styles.css: 264 / 332 px, 244 / 308 under
   * 1280 px). The handle on a panel's inner edge sets a width of the user's own: kept as
   * settings.leftWidth / rightWidth (px; null: the stylesheet's) and given back at start. A width
   * stays in its PANEL_W range and leaves the viewer at least MIN_VIEWER_W wide; a narrower
   * window narrows it for the time being (the width asked for is kept). Double-click (or Enter)
   * on the handle: the usual width again.
   */
  var PANEL_W = {
    left: { prop: '--left-w', key: 'leftWidth', min: 208, max: 560, label: 'Width of My Looks' },
    right: { prop: '--right-w', key: 'rightWidth', min: 280, max: 640, label: 'Width of the tools and controls' }
  };
  var MIN_VIEWER_W = 360;
  var panelUserW = { left: null, right: null }, panelHandles = {};
  A.PANEL_W = PANEL_W;

  /** A panel's width now (px): the user's (kept in range) or the stylesheet's. */
  function panelWidth(side) {
    var v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(PANEL_W[side].prop));
    return v > 0 ? v : (side === 'left' ? 264 : 332);
  }
  /** The widths a panel can take now: its PANEL_W range, less what keeps the viewer MIN_VIEWER_W wide. */
  function panelRange(side) {
    var spec = PANEL_W[side], ws = app && app.querySelector('.workspace');
    var total = ws && ws.clientWidth > 0 ? ws.clientWidth : window.innerWidth;
    var otherOpen = side === 'left' ? rightOpen : leftOpen;
    var other = otherOpen ? panelWidth(side === 'left' ? 'right' : 'left') : 0;
    return { min: spec.min, max: Math.max(spec.min, Math.min(spec.max, total - other - MIN_VIEWER_W)) };
  }
  function applyPanelWidth(side) {
    var spec = PANEL_W[side], st = document.documentElement.style, v = panelUserW[side];
    if (v === null) st.removeProperty(spec.prop);
    else {
      var rg = panelRange(side);
      st.setProperty(spec.prop, Math.round(D.clamp(v, rg.min, rg.max)) + 'px');
    }
    if (panelHandles[side]) panelHandles[side].sync();
  }
  /** Keeps the user's widths within the window (a resize, a panel opening). */
  function fitPanelWidths() {
    if (panelUserW.left !== null) applyPanelWidth('left');
    if (panelUserW.right !== null) applyPanelWidth('right');
    ['left', 'right'].forEach(function (side) { if (panelHandles[side]) panelHandles[side].sync(); });
  }
  var relayoutControls = D.rafThrottle(function () { if (UI.controls && UI.controls.relayout) UI.controls.relayout(); });
  /** Sets a panel's width (px; null: the usual one). final: the user is done (kept in the settings). */
  function setPanelWidth(side, px, final) {
    panelUserW[side] = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(Number(px));
    applyPanelWidth(side);
    if (side === 'right') relayoutControls();
    if (final) {
      var patch = {};
      patch[PANEL_W[side].key] = panelUserW[side];
      saveSettings(patch);
    }
  }
  A.setPanelWidth = function (side, px) { if (PANEL_W[side]) setPanelWidth(side, px, true); };
  /** { left, right }: each panel's width now (px) and the user's own (null: the usual one). */
  A.panelWidths = function () {
    return { left: panelWidth('left'), right: panelWidth('right'), user: { left: panelUserW.left, right: panelUserW.right } };
  };

  function setupPanelResize() {
    var ws = app.querySelector('.workspace');
    if (!ws) return;
    ['left', 'right'].forEach(function (side) {
      var el = h('div', {
        class: 'panel-resize panel-resize-' + side, role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
        'aria-controls': 'panel-' + side, 'aria-label': PANEL_W[side].label,
        title: 'Drag to resize · double-click: the usual width'
      });
      // Beside its panel in the Tab order (it is absolutely positioned: no grid cell).
      var panel = document.getElementById('panel-' + side);
      if (panel && panel.parentNode === ws) ws.insertBefore(el, side === 'left' ? panel.nextSibling : panel);
      else ws.appendChild(el);
      panelHandles[side] = D.resizer(el, {
        axis: 'x', sign: side === 'left' ? 1 : -1, step: 16,
        get: function () { return panelWidth(side); },
        range: function () { return panelRange(side); },
        set: function (px, final) { setPanelWidth(side, px, final); },
        onStart: function () { app.classList.add('is-resizing-panels'); },
        onEnd: function () { app.classList.remove('is-resizing-panels'); }
      });
    });
  }

  /** Gives back the widths the user set before (settings.leftWidth / rightWidth), without the slide. */
  function applyPanelSettings() {
    var any = false;
    ['left', 'right'].forEach(function (side) {
      var v = settings[PANEL_W[side].key];
      var px = typeof v === 'number' && isFinite(v) ? Math.round(v) : null;
      if (px === panelUserW[side]) return;
      panelUserW[side] = px;
      any = true;
    });
    if (!any || !app) return;
    app.classList.add('is-resizing-panels');
    applyPanelWidth('left');
    applyPanelWidth('right');
    relayoutControls();
    setTimeout(function () { app.classList.remove('is-resizing-panels'); }, 60);
  }

  function checkNarrow() {
    var n = window.innerWidth < 1280;
    if (n === narrow) return;
    narrow = n;
    app.classList.toggle('is-narrow', n);
    if (!leftUserSet || n) setPanel('left', !n);
    leftUserSet = false;
  }

  var currentTab = 'tools';
  function setTab(name) {
    currentTab = name;
    var focusHidden = false;
    ['tools', 'controls'].forEach(function (t) {
      var tab = document.getElementById('tab-' + t), pane = document.getElementById('pane-' + t);
      var on = t === name;
      if (!on && !pane.hidden && pane.contains(document.activeElement)) focusHidden = true;
      tab.classList.toggle('is-on', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      pane.hidden = !on;
    });
    // The focus was in the pane that just went hidden (Enter in the Tools search adds a tool and
    // shows Controls): keep it on the tab bar instead of letting it fall back to the page.
    if (focusHidden) document.getElementById('tab-' + name).focus();
    if (!rightOpen) setPanel('right', true);
    // Wheel sizes depend on the pane width, which reads as 0 while the pane is hidden.
    if (name === 'controls' && UI.controls && UI.controls.relayout) UI.controls.relayout();
  }
  A.setTab = setTab;

  function setupTabs() {
    ['tools', 'controls'].forEach(function (t) {
      var tab = document.getElementById('tab-' + t);
      tab.addEventListener('click', function () { setTab(t); });
      tab.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          var other = t === 'tools' ? 'controls' : 'tools';
          setTab(other);
          document.getElementById('tab-' + other).focus();
        }
      });
    });
    // Registered before the controls module so the pane is visible when it lays out.
    S.on('select', function (e) { if (e && e.id) setTab('controls'); updateControlsTab(); });
    S.on('showControls', function () { setTab('controls'); });
    S.on('showTools', function () { setTab('tools'); UI.library.focusSearch(); });
    S.on('look', function (e) { if (e && (e.kind === 'structure' || e.kind === 'replace')) updateControlsTab(); });
    setTab('tools');
  }

  function updateControlsTab() {
    var tab = document.getElementById('tab-controls');
    var t = S.selectedTool();
    var badge = D.$('.tab-badge', tab);
    if (badge) badge.textContent = t ? S.toolName(t) : '';
  }

  // ===========================================================================
  // Scopes dock
  // ===========================================================================
  function setupScopes() {
    var dock = document.getElementById('scopes-dock');
    var body = document.getElementById('scopes-body');
    var modes = document.getElementById('scopes-modes');
    var mode = settings.scopesMode || 'waveform';
    var open = false, scope = null, last = 0, timer = null;

    function ensure() {
      if (scope) return true;
      if (!UI.scopes || typeof UI.scopes.create !== 'function') {
        D.empty(body).appendChild(h('div', { class: 'panel-empty' }, 'Scopes are not available in this build.'));
        return false;
      }
      try {
        scope = UI.scopes.create({ mode: mode });
        D.empty(body).appendChild(scope.el);
        return true;
      } catch (err) {
        if (window.console) console.error(err);
        D.empty(body).appendChild(h('div', { class: 'panel-empty' }, 'Scopes failed to start.'));
        return false;
      }
    }
    function update() {
      timer = null;
      if (!open || !scope) return;
      var d = UI.renderer.displayed();
      if (!d) return;
      last = D.now();
      try { scope.update(d.data, d.width, d.height); } catch (err) { if (window.console) console.error(err); }
    }
    function request() {
      if (!open || timer) return;
      var wait = Math.max(0, 90 - (D.now() - last));
      timer = setTimeout(update, wait);
    }
    var seg = D.segmented([
      { value: 'waveform', label: 'Wave', title: 'Luma waveform' },
      { value: 'parade', label: 'Parade', title: 'RGB parade' },
      { value: 'vectorscope', label: 'Vector', title: 'Vectorscope (with skin-tone line)' },
      { value: 'histogram', label: 'Histo', title: 'Histogram' }
    ], mode, function (m) {
      mode = m;
      if (scope) { try { scope.setMode(m); } catch (e) { /* ignore */ } }
      saveSettings({ scopesMode: m });
      request();
    }, { label: 'Scope type', className: 'seg-sm' });
    modes.appendChild(seg.el);
    var closeBtn = document.getElementById('btn-scopes-close');
    if (closeBtn) closeBtn.addEventListener('click', function () { A.toggleScopes(false); });

    // The scope's height: --scopes-h on the dock (styles.css: 168 px, 124 on windows 760 px tall
    // or less). The handle on the dock's top edge sets one of the user's own, kept as
    // settings.scopesHeight (px; null: the usual one); it stays in SCOPES_H and leaves the tools /
    // controls above at least 180 px. Double-click (or Enter): the usual height.
    var SCOPES_H = { min: 96, max: 560 }, scopesUserH = null;
    var panelR = document.getElementById('panel-right');
    function scopesDefault() { return window.innerHeight > 0 && window.innerHeight <= 760 ? 124 : 168; }
    function scopesRange() {
      var room = panelR && panelR.clientHeight > 0 ? panelR.clientHeight - 300 : SCOPES_H.max;
      return { min: SCOPES_H.min, max: Math.max(SCOPES_H.min, Math.min(SCOPES_H.max, room)) };
    }
    function scopesNow() {
      if (scopesUserH === null) return scopesDefault();
      var rg = scopesRange();
      return Math.round(D.clamp(scopesUserH, rg.min, rg.max));
    }
    var scopesHandle = null;
    function applyScopesHeight() {
      if (scopesUserH === null) dock.style.removeProperty('--scopes-h');
      else dock.style.setProperty('--scopes-h', scopesNow() + 'px');
      if (scopesHandle) scopesHandle.sync();
    }
    function setScopesHeight(px, final) {
      scopesUserH = px === null || px === undefined || !isFinite(Number(px)) ? null : Math.round(Number(px));
      applyScopesHeight();
      if (final) saveSettings({ scopesHeight: scopesUserH });
    }
    var scopesGrip = h('div', {
      class: 'scopes-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Height of the scopes',
      title: 'Drag to resize · double-click: the usual height'
    });
    dock.insertBefore(scopesGrip, dock.firstChild);
    scopesHandle = D.resizer(scopesGrip, {
      axis: 'y', sign: -1, step: 16,
      get: scopesNow,
      range: scopesRange,
      set: setScopesHeight,
      onStart: function () { app.classList.add('is-resizing-scopes'); },
      onEnd: function () { app.classList.remove('is-resizing-scopes'); }
    });
    window.addEventListener('resize', D.debounce(applyScopesHeight, 120));
    function applyScopesHeightSetting() {
      var v = settings.scopesHeight;
      var px = typeof v === 'number' && isFinite(v) ? Math.round(v) : null;
      if (px !== scopesUserH) setScopesHeight(px, false);
    }
    applyScopesHeightSetting();

    A.toggleScopes = function (on) {
      open = on === undefined ? !open : !!on;
      dock.hidden = !open;
      app.classList.toggle('scopes-open', open);
      if (scopesBtn) { scopesBtn.setAttribute('aria-pressed', open ? 'true' : 'false'); scopesBtn.classList.toggle('is-on', open); }
      if (open) { if (!rightOpen) setPanel('right', true); applyScopesHeight(); if (ensure()) request(); }
      saveSettings({ scopesOpen: open });
    };
    /** Applies settings.scopesMode / scopesOpen (used when they load after the dock was built). */
    A.applyScopesSettings = function () {
      var m = settings.scopesMode;
      if (m && m !== mode && ['waveform', 'parade', 'vectorscope', 'histogram'].indexOf(m) >= 0) {
        mode = m;
        seg.set(m);
        if (scope) { try { scope.setMode(m); } catch (e) { /* ignore */ } }
      }
      if (!!settings.scopesOpen !== open) A.toggleScopes(!!settings.scopesOpen);
      applyScopesHeightSetting();
    };
    S.on('frame', request);
    S.on('view', request);
    S.on('image', request);
    if (settings.scopesOpen) A.toggleScopes(true);
  }
  A.toggleScopes = function () { /* replaced by setupScopes() */ };

  // ===========================================================================
  // Settings + session persistence
  // ===========================================================================
  var saveSettingsDebounced = D.debounce(function () {
    UI.host.storage.set(UI.host.KEYS.settings, settings).catch(function () { /* non-critical */ });
  }, 800);
  function saveSettings(patch) {
    Object.keys(patch || {}).forEach(function (k) { settings[k] = patch[k]; });
    saveSettingsDebounced();
  }
  /**
   * The chain footer's height the user dragged to (UI.chain's handle, state event
   * 'chainHeight'): kept as settings.chainHeight (px, null = automatic), given back at start;
   * the same for the pass column's width (state event 'passesWidth', settings.passesWidth).
   */
  function applyChainHeight() {
    if (settings.chainHeight !== undefined && UI.chain && UI.chain.setHeight) UI.chain.setHeight(settings.chainHeight);
    if (settings.passesWidth !== undefined && UI.chain && UI.chain.setPassesWidth) UI.chain.setPassesWidth(settings.passesWidth);
  }

  var sessionWarned = false;
  /**
   * Keeps the current look for the next start (browser and Photopea; Photoshop keeps its own).
   * When that fails (storage full), says so once a session. Resolves true when it was stored.
   */
  A.persistSession = function () {
    // Photoshop keeps its own; in Blender the look lives in the ChimeraFX node.
    if (UI.host.kind === 'photoshop' || UI.host.kind === 'blender') return Promise.resolve(false);
    return UI.host.storage.set(UI.host.KEYS.session, { look: S.look, savedAt: Date.now() }).then(function (stored) {
      return stored !== false;
    }, function (err) {
      if (sessionWarned) return false;
      sessionWarned = true;
      if (window.console) console.warn('[ChimeraFX] could not persist the session:', err && err.message);
      D.toast('Your work in progress can’t be kept for next time: ' + (err && err.quota ? 'browser storage is full.' : errText(err)), { kind: 'warn' });
      return false;
    });
  };
  var saveSession = D.debounce(function () { A.persistSession(); }, 700);

  // ===========================================================================
  // Drag & drop / paste of files
  // ===========================================================================
  function isImageFile(f) {
    return (f.type && f.type.indexOf('image/') === 0) || /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|heic)$/i.test(f.name || '');
  }

  A.handleFile = function (file) {
    var name = file.name || '';
    // A look pack (Export all looks… in My Looks) goes back into My Looks.
    if (/\.cfxlooks$/i.test(name) && UI.presets && typeof UI.presets.importText === 'function') {
      UI.host.readFile(file, false).then(function (r) { UI.presets.importText(r.text, name); }, function (e) { D.toast(errText(e), { kind: 'error' }); });
      return;
    }
    if (isLookFileName(name)) {
      // A look is loaded; a pack or a list of looks saved as .json / .cfxlook goes to My Looks.
      UI.host.readFile(file, false).then(function (r) { A.importLookText(r.text, name); }, function (e) { D.toast(errText(e), { kind: 'error' }); });
    } else if (/\.cube$/i.test(name)) {
      UI.host.readFile(file, false).then(function (r) { A.addLutFromText(r.text, name); }, function (e) { D.toast(errText(e), { kind: 'error' }); });
    } else if (isImageFile(file)) {
      A.openImageFile(file);
    } else {
      D.toast('“' + name + '” is not an image, a look (' + LS.look.FILE_EXT + ', .json), a look pack (' + PACK_EXT + ') or a .cube LUT.', { kind: 'warn' });
    }
  };

  function setupDropAndPaste() {
    var overlay = document.getElementById('drop-overlay');
    var depth = 0;
    function hasFiles(e) {
      var t = e.dataTransfer && e.dataTransfer.types;
      if (!t) return false;
      for (var i = 0; i < t.length; i++) if (t[i] === 'Files') return true;
      return false;
    }
    function hide() { depth = 0; if (overlay) overlay.classList.remove('is-on'); }
    window.addEventListener('dragenter', function (e) {
      if (A.lookDropTarget(e)) { e.preventDefault(); return; }
      if (S.drag || !hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      if (overlay) overlay.classList.add('is-on');
    });
    window.addEventListener('dragover', function (e) {
      if (A.lookDropTarget(e)) {
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ }
        return;
      }
      if (S.drag || !hasFiles(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ }
    });
    window.addEventListener('dragleave', function (e) {
      if (S.drag || !hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) hide();
    });
    // Capture phase: always hide the overlay, even when a drop target inside the page (the
    // LUT field) handles the file and stops the event before it bubbles up to the window.
    window.addEventListener('drop', function () { hide(); }, true);
    window.addEventListener('drop', function (e) {
      if (A.dropLook(e)) return;
      if (S.drag || !hasFiles(e)) return;
      e.preventDefault();
      hide();
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) A.handleFile(f);
    });
    document.addEventListener('paste', function (e) {
      if (D.isTyping(e.target) || D.modalOpen()) return;
      var cd = e.clipboardData;
      if (!cd) return;
      var items = cd.items || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var f = items[i].getAsFile();
          if (f && isImageFile(f)) { e.preventDefault(); A.openImageFile(f); return; }
          if (f) { e.preventDefault(); A.handleFile(f); return; }
        }
      }
      // Text: a look, a look pack, a .cube LUT, or a toast saying what the clipboard can hold.
      var text = cd.getData && cd.getData('text/plain');
      if (!text || !/\S/.test(text)) return;
      e.preventDefault();
      A.pasteText(text);
    });
  }

  /**
   * True when `e` is a saved look's card dragged over the image (the viewer): it takes the drop
   * as Load. Drops anywhere else stay with their own targets (the passes, the chain) or do nothing.
   */
  A.lookDropTarget = function (e) {
    if (!S.drag || S.drag.kind !== 'look' || !S.drag.lookId) return false;
    var viewer = document.getElementById('viewer');
    return !!(viewer && e && e.target && viewer.contains(e.target));
  };
  /** drop: a saved look's card on the image loads it, like a click on the card (one undo step). Returns true when taken. */
  A.dropLook = function (e) {
    if (!A.lookDropTarget(e)) return false;
    e.preventDefault();
    if (UI.presets && typeof UI.presets.load === 'function') UI.presets.load(S.drag.lookId);
    return true;
  };

  // ===========================================================================
  // App-level shortcuts (core editing shortcuts live in UI.state)
  // ===========================================================================
  function onKeyDown(e) {
    if (e.defaultPrevented || D.modalOpen()) return;
    var mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey) return;
    var k = (e.key || '').toLowerCase();
    if (k === 'o' && !e.shiftKey) {
      if (UI.host.kind === 'browser') { e.preventDefault(); A.openImage(); }
    } else if (k === 's' && !e.shiftKey) {
      e.preventDefault();
      UI.presets.saveCurrent();
    } else if (k === 'e' && e.shiftKey) {
      if (UI.host.kind === 'browser') { e.preventDefault(); A.exportImage('png'); }
    }
  }

  // ===========================================================================
  // Boot
  // ===========================================================================
  function fatal(msg) {
    var el = document.getElementById('app') || document.body;
    D.empty(el);
    el.appendChild(h('div', { class: 'fatal' },
      h('div', { class: 'fatal-title' }, 'ChimeraFX could not start'),
      h('p', null, msg)));
  }

  function safeInit(name, fn) {
    try { fn(); } catch (err) {
      if (window.console) console.error('[ChimeraFX] ' + name + ' failed to initialise:', err);
      D.toast(name + ' failed to start: ' + errText(err), { kind: 'error', sticky: true });
    }
  }

  function onInit(res) {
    res = res || {};
    S.info = res.info || null;
    // res.settings are the host's own settings (Photoshop: strengthMode, lastLook…; kept in
    // UI.host.settings). The Studio's UI settings live under UI.host.KEYS.settings in host storage.
    if (UI.host.kind === 'photoshop') {
      UI.host.storage.get(UI.host.KEYS.settings).then(function (st) {
        if (!st || typeof st !== 'object') return;
        Object.keys(st).forEach(function (k) { settings[k] = st[k]; });
        if (A.applyScopesSettings) A.applyScopesSettings();
        applyChainHeight();
        applyPanelSettings();
      }, function () { /* ignore */ });
    }
    if (res.look) {
      try {
        var w = S.setLook(res.look, { record: false, source: 'init' });
        S.clearHistory();
        if (w && w.length) D.toast(w.join(' · '), { kind: 'warn' });
      } catch (err) {
        D.toast('The saved look could not be restored: ' + errText(err), { kind: 'warn' });
      }
    }
    A.markCloseBaseline(); // what Esc may close without asking (Photoshop)
    updateHostInfo();
    syncPassLayers();
    if (UI.host.kind === 'photoshop') {
      S.emit('applyOptions', { passLayers: UI.host.passLayers() });
      // Re-edit of a look applied as separate layers: what the Layers panel holds that the look can't.
      if (res.info && res.info.notice) D.toast(String(res.info.notice), { kind: 'warn', timeout: 12000 });
    }
    if (res.image && res.image.data) {
      var info = res.info || {};
      setImage({
        width: res.image.width, height: res.image.height, data: res.image.data,
        sourceWidth: info.width || res.image.width, sourceHeight: info.height || res.image.height,
        // image.full: the host sent the full-resolution image (Photopea), which Apply renders from
        name: info.layerName || info.docName || 'Layer', keepFull: !!res.image.full, clipToSource: !!info.clipToSource
      });
    } else {
      if (UI.host.kind === 'photoshop') D.toast('Photoshop sent no image — showing the sample scene instead.', { kind: 'warn' });
      if (UI.host.kind === 'photopea') D.toast('No document is open in Photopea — showing the sample scene. Open an image there, then click Reload.', { kind: 'warn', timeout: 9000 });
      if (UI.host.kind === 'blender') D.toast('Blender sent no frame — showing the sample scene. Click Re-render to render the ChimeraFX node’s frame.', { kind: 'warn', timeout: 9000 });
      if (UI.host.kind === 'craft') D.toast(hostName() + ' sent no image — showing the sample scene. Open an image there and select a layer, then click Reload.', { kind: 'warn', timeout: 9000 });
      A.loadSample();
    }
    endBoot();
  }

  function onInitError(err) {
    if (window.console) console.error('[ChimeraFX] host init failed:', err);
    if (UI.host.kind === 'photoshop') bootFailed = true;
    D.toast(errText(err) + ' Showing the sample scene instead.', { kind: 'error', sticky: UI.host.kind === 'photoshop' });
    updateHostInfo();
    A.loadSample();
    endBoot();
  }

  /**
   * Ends .is-booting (Apply waits for it; while it is on, My Looks folding in a narrow window and
   * the pass column's first width don't slide). The layout boot set is computed first: a
   * transition starts with the style computed after a change, so in browser mode, where the
   * whole boot runs in one task, removing the class in the same style update would slide them
   * after all.
   */
  function endBoot() {
    void app.offsetWidth; // computes the styles boot set while .is-booting still holds
    app.classList.remove('is-booting');
  }

  /**
   * Photoshop mode is chosen from window.uxpHost (the plugin's page URL carries no hint).
   * The UXP WebView should provide it before any page script runs; on a local (non-http)
   * page, give a late bridge a moment before settling on browser mode.
   */
  var HOST_WAIT_MS = 600;
  function whenHostKnown(cb) {
    var proto = (window.location && window.location.protocol) || '';
    if (UI.host.detect() === 'photoshop' || /^https?:$/.test(proto)) { cb(); return; }
    var t0 = D.now();
    (function poll() {
      if (UI.host.detect() === 'photoshop' || D.now() - t0 > HOST_WAIT_MS) { cb(); return; }
      setTimeout(poll, 25);
    })();
  }

  function boot() {
    app = document.getElementById('app');
    if (!app) return;
    if (!LS || !LS.look || !LS.Session) {
      fatal('The engine bundle (dist/chimerafx-engine.js) did not load. Run “node scripts/build.mjs” and reload.');
      return;
    }
    whenHostKnown(start);
  }

  /** The toolbar brand: the ChimeraFX dot mark (UI.dom.markSvg) and the engine version. */
  function fillBrand() {
    var mark = document.getElementById('brand-mark'), ver = document.getElementById('brand-ver');
    if (mark && !mark.firstChild) mark.innerHTML = D.markSvg({ className: 'brand-mark-svg' });
    if (ver) ver.textContent = LS.VERSION || '';
  }

  function start() {
    UI.host.detect();
    S.init(null);
    D.hydrateIcons(document);
    fillBrand();
    // Settings first (browser: synchronous localStorage) so panels start in the right state.
    safeInit('Toolbar', setupToolbar);
    safeInit('Tabs', setupTabs);
    safeInit('Viewer', function () { UI.viewer.init(document.getElementById('viewer')); });
    safeInit('Chain', function () { UI.chain.init(document.getElementById('chain')); });
    S.on('chainHeight', function (e) { saveSettings({ chainHeight: e && typeof e.height === 'number' ? e.height : null }); });
    S.on('passesWidth', function (e) { saveSettings({ passesWidth: e && typeof e.width === 'number' ? e.width : null }); });
    safeInit('Library', function () { UI.library.init(document.getElementById('pane-tools')); });
    safeInit('Controls', function () { UI.controls.init(document.getElementById('pane-controls')); });
    safeInit('My Looks', function () { UI.presets.init(document.getElementById('presets')); });
    S.installKeyboard();
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('keydown', A.onEscapeKey); // after every other Esc handler (Photoshop: ask before closing)
    safeInit('Drag and drop', setupDropAndPaste);
    UI.host.onStatus(onHostStatus);
    S.on('renderError', function (e) {
      if (!e || e.repeat) return;
      D.toast((e.toolName ? '“' + e.toolName + '” could not render: ' : 'The preview could not render: ') + e.message +
        (e.toolName ? ' — disable or remove it to continue.' : ''), { kind: 'error' });
    });
    S.on('look', function (e) { if (e) saveSession(); });
    safeInit('Panel widths', setupPanelResize);
    checkNarrow();
    window.addEventListener('resize', D.debounce(function () { checkNarrow(); fitPanelWidths(); UI.controls.relayout(); }, 120));
    var ps = UI.host.kind === 'photoshop';
    UI.viewer.setLoading(ps ? 'Connecting to Photoshop…' : UI.host.kind === 'blender' || UI.host.kind === 'craft' ? 'Connecting to ' + hostName() + '…' : 'Starting…');
    // Browser: UI settings come from localStorage before the scopes dock is built. Photoshop:
    // storage requests wait for the cfx:hello handshake, so they are read after init (onInit).
    var pre = ps ? Promise.resolve(null) : UI.host.storage.get(UI.host.KEYS.settings);
    pre.then(function (st) {
      if (st && typeof st === 'object') Object.keys(st).forEach(function (k) { settings[k] = st[k]; });
      applyChainHeight();
      applyPanelSettings();
    }, function () { /* ignore */ }).then(function () {
      safeInit('Scopes', setupScopes);
      return UI.host.init();
    }).then(onInit, onInitError);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.ChimeraFXUI, window.ChimeraFX);
