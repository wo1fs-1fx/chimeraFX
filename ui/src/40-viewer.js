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
