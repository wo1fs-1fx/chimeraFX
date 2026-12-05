// A small stand-in DOM for headless UI tests (tests/ui-picker.test.mjs, tests/ui-luts.test.mjs).
// No dependencies. Enough to drive the Studio's popovers in node:vm:
//  - a tree of elements and text nodes: appendChild / insertBefore / removeChild / remove, contains,
//    parentNode, childNodes / children / firstChild / lastChild, isConnected, cloneNode
//  - attributes, id, className + classList, title, tabIndex, disabled and hidden (reflected), type,
//    value, textContent, style (plain properties, cssText, setProperty)
//  - events: addEventListener(type, fn, capture | { capture, once }), dispatchEvent through the
//    capture, target and bubble phases (the ancestors, the document, then the window),
//    stopPropagation, stopImmediatePropagation, preventDefault / defaultPrevented; el.click();
//    focus() / blur() keep document.activeElement and send focus / blur / focusin / focusout
//  - querySelector(All), matches and closest for simple selectors: tag, #id, .class, [attr],
//    [attr="v"], compound selectors, descendant and child (>) combinators, comma lists
//  - no layout: sizes and getBoundingClientRect() are 0 unless a test sets el._rect
//    ({ left, top, width, height }); canvas.getContext() is null (nothing is drawn)
// domSandbox() returns a vm context whose window and document are these fakes. The document
// stays 'loading' (DOMContentLoaded never fires), so the Studio's boot code does not run.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';

const SVGNS = 'http://www.w3.org/2000/svg';
const HTMLNS = 'http://www.w3.org/1999/xhtml';
const FOCUSABLE = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);

export class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, {
      bubbles: true, cancelable: true, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      clientX: 0, clientY: 0, key: '', code: '', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
      repeat: false, detail: 0, relatedTarget: null
    }, init);
    this.type = type;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.propagationStopped = false;
    this.immediateStopped = false;
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = true; this.immediateStopped = true; }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
function captureOf(opts) { return typeof opts === 'boolean' ? opts : !!(opts && opts.capture); }
function listeners(node) { return node._listeners || (node._listeners = []); }
function addListener(node, type, fn, opts) {
  if (typeof fn !== 'function') return;
  const capture = captureOf(opts), list = listeners(node);
  if (list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) return;
  list.push({ type, fn, capture, once: !!(opts && typeof opts === 'object' && opts.once) });
}
function removeListener(node, type, fn, opts) {
  const capture = captureOf(opts);
  node._listeners = listeners(node).filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
}
/** Runs node's listeners for ev: phase 1 = capture ones, 3 = the others (2, at the target: capture ones, then the others). */
function invoke(node, ev, phase) {
  const passes = phase === 2 ? [true, false] : [phase === 1];
  ev.currentTarget = node;
  ev.eventPhase = phase;
  for (const capture of passes) {
    for (const l of listeners(node).slice()) {
      if (l.type !== ev.type || l.capture !== capture) continue;
      if (!listeners(node).includes(l)) continue; // removed by an earlier listener
      if (l.once) removeListener(node, l.type, l.fn, l.capture);
      l.fn.call(node, ev);
      if (ev.immediateStopped) return;
    }
  }
}
function dispatch(win, target, ev) {
  ev.target = target;
  const path = [];
  for (let n = target.parentNode; n; n = n.parentNode) path.push(n);
  const top = path.length ? path[path.length - 1] : target;
  if (top && top.nodeType === 9 && target !== win) path.push(win);
  for (let i = path.length - 1; i >= 0 && !ev.propagationStopped; i--) invoke(path[i], ev, 1);
  if (!ev.propagationStopped) invoke(target, ev, 2);
  if (ev.bubbles) for (let i = 0; i < path.length && !ev.propagationStopped; i++) invoke(path[i], ev, 3);
  ev.currentTarget = null;
  ev.eventPhase = 0;
  return !ev.defaultPrevented;
}

// ---------------------------------------------------------------------------
// Selectors: tag, #id, .class, [attr], [attr="v"]; descendant and child combinators; commas
// ---------------------------------------------------------------------------
const selectorCache = new Map();
function parseCompound(s) {
  const out = { tag: null, id: null, classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|(\*)/g;
  let m, pos = 0;
  while ((m = re.exec(s))) {
    if (m.index !== pos) throw new Error('fake-dom: unsupported selector "' + s + '"');
    pos = re.lastIndex;
    if (m[1]) out.tag = m[1].toLowerCase();
    else if (m[2]) out.id = m[2];
    else if (m[3]) out.classes.push(m[3]);
    else if (m[4]) out.attrs.push({ name: m[4], value: m[5] !== undefined ? m[5] : (m[6] !== undefined ? m[6] : m[7]) });
  }
  if (pos !== s.length) throw new Error('fake-dom: unsupported selector "' + s + '"');
  return out;
}
/** Splits `s` at the characters in `seps` that are outside [...] and quotes; keeps the separators. */
function scan(s, seps) {
  const out = [];
  let cur = '', depth = 0, quote = null;
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (depth === 0 && seps.includes(ch)) { out.push(cur, ch); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
function parseSelector(sel) {
  if (selectorCache.has(sel)) return selectorCache.get(sel);
  const list = scan(sel, ',').filter((p, i) => i % 2 === 0).map((part) => {
    const steps = [];
    let comb = ' ';
    for (const t of scan(part.trim(), ' >')) {
      if (t === '>') { comb = '>'; continue; }
      if (t === ' ' || t === '') continue;
      steps.push({ comb, compound: parseCompound(t) });
      comb = ' ';
    }
    return steps;
  });
  selectorCache.set(sel, list);
  return list;
}
function matchCompound(el, c) {
  if (!el || el.nodeType !== 1) return false;
  if (c.tag && el.localName !== c.tag) return false;
  if (c.id && el.getAttribute('id') !== c.id) return false;
  for (const k of c.classes) if (!el.classList.contains(k)) return false;
  for (const a of c.attrs) {
    if (!el.hasAttribute(a.name)) return false;
    if (a.value !== undefined && el.getAttribute(a.name) !== a.value) return false;
  }
  return true;
}
function matchSteps(el, steps, i) {
  if (!matchCompound(el, steps[i].compound)) return false;
  if (i === 0) return true;
  if (steps[i].comb === '>') return matchSteps(el.parentNode, steps, i - 1);
  for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) if (matchSteps(p, steps, i - 1)) return true;
  return false;
}
function matches(el, sel) { return parseSelector(sel).some((steps) => matchSteps(el, steps, steps.length - 1)); }
function descendants(root, out = []) {
  for (const c of root.childNodes) if (c.nodeType === 1) { out.push(c); descendants(c, out); }
  return out;
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------
function makeStyle() {
  const style = {
    setProperty(k, v) { style[k] = String(v); },
    getPropertyValue(k) { return style[k] === undefined ? '' : String(style[k]); },
    removeProperty(k) { delete style[k]; }
  };
  Object.defineProperty(style, 'cssText', {
    get() { return ''; },
    set(text) {
      String(text).split(';').forEach((d) => {
        const i = d.indexOf(':');
        if (i > 0) style[d.slice(0, i).trim().replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = d.slice(i + 1).trim();
      });
    }
  });
  return style;
}

class FakeText {
  constructor(doc, text) { this.ownerDocument = doc; this.nodeType = 3; this.data = String(text); this.parentNode = null; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  get nodeValue() { return this.data; }
  cloneNode() { return new FakeText(this.ownerDocument, this.data); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
}

class FakeElement {
  constructor(doc, tag, ns) {
    this.ownerDocument = doc;
    this.nodeType = 1;
    this.namespaceURI = ns || HTMLNS;
    this.localName = ns === SVGNS ? tag : String(tag).toLowerCase();
    this.tagName = ns === SVGNS ? tag : String(tag).toUpperCase();
    this._attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.style = makeStyle();
    this.value = '';
    this.checked = false;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this._rect = null;
    if (this.localName === 'canvas') { this.width = 300; this.height = 150; }
  }
  // tree
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get nextSibling() { const s = this.parentNode ? this.parentNode.childNodes : []; return s[s.indexOf(this) + 1] || null; }
  get previousSibling() { const s = this.parentNode ? this.parentNode.childNodes : []; return s[s.indexOf(this) - 1] || null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) {
    const i = this.childNodes.indexOf(c);
    if (i < 0) throw new Error('fake-dom: removeChild of a node that is not a child');
    const doc = this.ownerDocument, active = doc._active;
    this.childNodes.splice(i, 1);
    c.parentNode = null;
    if (active && c.nodeType === 1 && c.contains(active)) doc._active = null;
    return c;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  cloneNode(deep) {
    const c = new FakeElement(this.ownerDocument, this.localName, this.namespaceURI);
    this._attrs.forEach((v, k) => c._attrs.set(k, v));
    if (deep) this.childNodes.forEach((n) => c.appendChild(n.cloneNode(true)));
    return c;
  }
  // attributes
  setAttribute(k, v) { this._attrs.set(String(k), String(v)); }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  hasAttribute(k) { return this._attrs.has(k); }
  removeAttribute(k) { this._attrs.delete(k); }
  toggleAttribute(k, on) { on = on === undefined ? !this._attrs.has(k) : !!on; if (on) this._attrs.set(k, ''); else this._attrs.delete(k); return on; }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get classList() {
    const el = this;
    const list = () => el.className.split(/\s+/).filter(Boolean);
    const put = (arr) => el.setAttribute('class', arr.join(' '));
    return {
      contains: (c) => list().includes(c),
      add: (...cs) => { const l = list(); cs.forEach((c) => { if (!l.includes(c)) l.push(c); }); put(l); },
      remove: (...cs) => put(list().filter((c) => !cs.includes(c))),
      toggle: (c, force) => {
        const has = list().includes(c), on = force === undefined ? !has : !!force;
        if (on && !has) put(list().concat(c)); else if (!on && has) put(list().filter((x) => x !== c));
        return on;
      },
      get length() { return list().length; },
      item: (i) => list()[i] || null
    };
  }
  get title() { return this.getAttribute('title') || ''; }
  set title(v) { this.setAttribute('title', v); }
  get type() { return this.getAttribute('type') || (this.localName === 'input' ? 'text' : (this.localName === 'button' ? 'submit' : '')); }
  set type(v) { this.setAttribute('type', v); }
  get tabIndex() {
    const t = this.getAttribute('tabindex');
    if (t !== null && t !== '' && isFinite(+t)) return +t;
    return FOCUSABLE.has(this.tagName) ? 0 : -1;
  }
  set tabIndex(v) { this.setAttribute('tabindex', String(v)); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { this.toggleAttribute('disabled', !!v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { this.toggleAttribute('hidden', !!v); }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) {
    this.childNodes.slice().forEach((n) => this.removeChild(n));
    if (v !== '' && v !== null && v !== undefined) this.appendChild(new FakeText(this.ownerDocument, v));
  }
  get innerHTML() { return ''; }
  set innerHTML(v) {
    if (v !== '') throw new Error('fake-dom: innerHTML is not supported (stub the caller, e.g. UI.dom.icon)');
    this.textContent = '';
  }
  // events
  addEventListener(type, fn, opts) { addListener(this, type, fn, opts); }
  removeEventListener(type, fn, opts) { removeListener(this, type, fn, opts); }
  dispatchEvent(ev) { return dispatch(this.ownerDocument.defaultView, this, ev); }
  click() { if (!this.disabled) this.dispatchEvent(new FakeEvent('click', { detail: 1 })); }
  focus() { this.ownerDocument._focus(this); }
  blur() { if (this.ownerDocument._active === this) this.ownerDocument._focus(null); }
  // layout (none)
  getBoundingClientRect() {
    const r = this._rect || { left: 0, top: 0, width: 0, height: 0 };
    return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
  }
  get offsetWidth() { return this._rect ? this._rect.width : 0; }
  get offsetHeight() { return this._rect ? this._rect.height : 0; }
  get clientWidth() { return this._rect ? this._rect.width : 0; }
  get clientHeight() { return this._rect ? this._rect.height : 0; }
  get offsetTop() { return this._rect ? this._rect.top : 0; }
  get offsetLeft() { return this._rect ? this._rect.left : 0; }
  get scrollHeight() { return this.clientHeight; }
  scrollIntoView() {}
  getContext() { return null; }
  select() {}
  setSelectionRange() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false; }
  // selectors
  matches(sel) { return matches(this, sel); }
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (matches(n, sel)) return n; return null; }
  querySelectorAll(sel) { return descendants(this).filter((n) => matches(n, sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

/** A document whose defaultView is `win` (window events land on win via addListener). */
export function createDocument(win) {
  const doc = {
    nodeType: 9,
    readyState: 'loading',
    defaultView: win,
    parentNode: null,
    _active: null,
    createElement: (tag) => new FakeElement(doc, tag, HTMLNS),
    createElementNS: (ns, tag) => new FakeElement(doc, tag, ns),
    createTextNode: (text) => new FakeText(doc, text),
    get activeElement() { return doc._active || doc.body; },
    getElementById: (id) => descendants(doc.documentElement).find((n) => n.getAttribute('id') === id) || null,
    getElementsByTagName: (tag) => descendants(doc.documentElement).filter((n) => n.localName === String(tag).toLowerCase()),
    querySelectorAll: (sel) => [doc.documentElement].concat(descendants(doc.documentElement)).filter((n) => matches(n, sel)),
    querySelector: (sel) => doc.querySelectorAll(sel)[0] || null,
    contains: (n) => { for (; n; n = n.parentNode) if (n === doc) return true; return false; },
    addEventListener: (type, fn, opts) => addListener(doc, type, fn, opts),
    removeEventListener: (type, fn, opts) => removeListener(doc, type, fn, opts),
    dispatchEvent: (ev) => dispatch(win, doc, ev),
    /** Moves the focus (blur, focusout, focus, focusin, as browsers do). */
    _focus(el) {
      const prev = doc._active;
      if (el === prev) return;
      doc._active = el;
      if (prev) {
        prev.dispatchEvent(new FakeEvent('blur', { bubbles: false, relatedTarget: el }));
        prev.dispatchEvent(new FakeEvent('focusout', { relatedTarget: el }));
      }
      if (el) {
        el.dispatchEvent(new FakeEvent('focus', { bubbles: false, relatedTarget: prev }));
        el.dispatchEvent(new FakeEvent('focusin', { relatedTarget: prev }));
      }
    }
  };
  const html = new FakeElement(doc, 'html', HTMLNS);
  html.parentNode = doc;
  doc.documentElement = html;
  doc.head = html.appendChild(new FakeElement(doc, 'head', HTMLNS));
  doc.body = html.appendChild(new FakeElement(doc, 'body', HTMLNS));
  doc.childNodes = [html];
  return doc;
}

/**
 * A vm context with the fake window + document. run(file) loads a classic script into it.
 * Timers are real (unref'd) and cleared by dispose(). opts: { width, height } of the window.
 */
export function domSandbox(root, opts = {}) {
  const timers = new Set();
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-fake-dom' },
    location: { search: '', hash: '', href: 'http://127.0.0.1:4317/ui/index.html', protocol: 'http:' },
    innerWidth: opts.width || 1100,
    innerHeight: opts.height || 680,
    devicePixelRatio: 1,
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    ImageData: class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } }
  };
  sb.window = sb;
  sb.self = sb;
  sb.addEventListener = (type, fn, o) => addListener(sb, type, fn, o);
  sb.removeEventListener = (type, fn, o) => removeListener(sb, type, fn, o);
  sb.dispatchEvent = (ev) => dispatch(sb, sb, ev);
  const document = createDocument(sb);
  sb.document = document;
  vm.createContext(sb);
  return {
    sb, document, timers,
    run(file) { vm.runInContext(readFileSync(file, 'utf8'), sb, { filename: relative(root, file) }); },
    /** A new event (plain init values: button, key, clientX, relatedTarget …). */
    event(type, init) { return new FakeEvent(type, init); },
    /** pointerdown, mousedown, pointerup, mouseup, click on el, as a mouse click does; returns the events. */
    click(el, init) {
      const seq = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].map((type) => new FakeEvent(type, init));
      seq.forEach((ev) => el.dispatchEvent(ev));
      return seq;
    },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}
