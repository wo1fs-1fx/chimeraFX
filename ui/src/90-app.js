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
