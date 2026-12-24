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
