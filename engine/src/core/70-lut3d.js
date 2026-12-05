/*
 * ChimeraFX engine — 3D LUTs.
 *
 * Runs of consecutive "color" tools (pure per-pixel functions) are baked into a
 * single 3D LUT and applied with tetrahedral interpolation. That makes a chain
 * of ten color tools cost about the same as one, and lets a look's color part
 * be exported as a .cube file for Photoshop's Color Lookup adjustment layer.
 *
 * Internal LUTs index LINEAR input through a shaper:
 *   S(x) = 0.8 * sRGB_OETF(x)                  for 0 <= x <= 1
 *   S(x) = 0.8 + 0.2 * log2(x) / log2(XMAX)    for 1 <  x <= XMAX (16, +4 stops)
 * so 80% of the grid covers the normal [0, 1] range with sRGB-like spacing and
 * the rest keeps highlight headroom (glows, exposure pushes) for later tools.
 * Grid outputs are stored as linear values.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var L = LS.lut = {};

  var XMAX = 16, LOG2_XMAX = 4;
  L.XMAX = XMAX;

  L.shape = function (x) {
    if (!(x > 0)) return 0;
    if (x <= 1) return 0.8 * C.linearToSrgb(x);
    if (x >= XMAX) return 1;
    return 0.8 + 0.2 * (Math.log(x) / Math.LN2) / LOG2_XMAX;
  };
  L.unshape = function (s) {
    if (!(s > 0)) return 0;
    if (s <= 0.8) return C.srgbToLinear(s / 0.8);
    if (s >= 1) return XMAX;
    return Math.pow(2, (s - 0.8) / 0.2 * LOG2_XMAX);
  };

  // Fast shaper: table over q = sqrt(x / XMAX), linear interpolation.
  var SH_N = 16384, SH = null;
  function shTable() {
    if (!SH) {
      SH = new Float32Array(SH_N + 2);
      for (var i = 0; i <= SH_N + 1; i++) { var q = Math.min(1, i / SH_N); SH[i] = L.shape(q * q * XMAX); }
    }
    return SH;
  }
  L.shapeFast = function (x) {
    if (!(x > 0)) return 0;
    if (x >= XMAX) return 1;
    var T = SH || shTable();
    var f = Math.sqrt(x / XMAX) * SH_N, i = f | 0;
    return T[i] + (T[i + 1] - T[i]) * (f - i);
  };

  /**
   * Bakes a chain of color functions into a LUT of `size`^3 entries.
   * Each fn(c) mutates c = [r, g, b] (linear) in place.
   * Returns { size, data: Float32Array(size^3 * 3) } with red varying fastest.
   */
  L.bake = function (fns, size) {
    size = Math.max(2, size | 0);
    var data = new Float32Array(size * size * size * 3);
    var axis = new Float64Array(size), c = new Float64Array(3);
    for (var i = 0; i < size; i++) axis[i] = L.unshape(i / (size - 1));
    var p = 0, nf = fns.length;
    for (var b = 0; b < size; b++) {
      for (var g = 0; g < size; g++) {
        for (var r = 0; r < size; r++) {
          c[0] = axis[r]; c[1] = axis[g]; c[2] = axis[b];
          for (var k = 0; k < nf; k++) fns[k](c);
          for (var ch = 0; ch < 3; ch++) {
            var v = c[ch];
            data[p++] = v > 0 ? (v < XMAX ? v : XMAX) : 0; // also maps NaN -> 0
          }
        }
      }
    }
    return { size: size, data: data };
  };

  /**
   * Applies a baked LUT in place to an interleaved RGB float buffer, for pixel
   * indices [start, end). Tetrahedral interpolation.
   */
  L.apply = function (lut, buf, start, end) {
    var N = lut.size, N1 = N - 1, D = lut.data;
    var dR = 3, dG = 3 * N, dB = 3 * N * N;
    var T = SH || shTable();
    var s0 = (start || 0), s1 = end === undefined ? buf.length / 3 : end;
    for (var px = s0; px < s1; px++) {
      var o = px * 3;
      var r = buf[o], g = buf[o + 1], b = buf[o + 2], f, i;
      // inline shaper
      if (!(r > 0)) r = 0; else if (r >= XMAX) r = 1; else { f = Math.sqrt(r / XMAX) * SH_N; i = f | 0; r = T[i] + (T[i + 1] - T[i]) * (f - i); }
      if (!(g > 0)) g = 0; else if (g >= XMAX) g = 1; else { f = Math.sqrt(g / XMAX) * SH_N; i = f | 0; g = T[i] + (T[i + 1] - T[i]) * (f - i); }
      if (!(b > 0)) b = 0; else if (b >= XMAX) b = 1; else { f = Math.sqrt(b / XMAX) * SH_N; i = f | 0; b = T[i] + (T[i + 1] - T[i]) * (f - i); }
      var fr = r * N1, fg = g * N1, fb = b * N1;
      var ir = fr | 0, ig = fg | 0, ib = fb | 0;
      if (ir >= N1) ir = N1 - 1; if (ig >= N1) ig = N1 - 1; if (ib >= N1) ib = N1 - 1;
      fr -= ir; fg -= ig; fb -= ib;
      var base = (ib * N + ig) * N * 3 + ir * 3;
      var c000 = base, c111 = base + dR + dG + dB, a1, a2, w0, w1, w2, w3;
      if (fr > fg) {
        if (fg > fb) { a1 = base + dR; a2 = base + dR + dG; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; }
        else if (fr > fb) { a1 = base + dR; a2 = base + dR + dB; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; }
        else { a1 = base + dB; a2 = base + dR + dB; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; }
      } else {
        if (fb > fg) { a1 = base + dB; a2 = base + dG + dB; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; }
        else if (fb > fr) { a1 = base + dG; a2 = base + dG + dB; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; }
        else { a1 = base + dG; a2 = base + dR + dG; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; }
      }
      buf[o] = w0 * D[c000] + w1 * D[a1] + w2 * D[a2] + w3 * D[c111];
      buf[o + 1] = w0 * D[c000 + 1] + w1 * D[a1 + 1] + w2 * D[a2 + 1] + w3 * D[c111 + 1];
      buf[o + 2] = w0 * D[c000 + 2] + w1 * D[a1 + 2] + w2 * D[a2 + 2] + w3 * D[c111 + 2];
    }
  };

  /** Evaluates a baked LUT for one linear color (slow path, for tests/UI). */
  L.lookup = function (lut, r, g, b, out) {
    var tmp = new Float32Array([r, g, b]);
    L.apply(lut, tmp, 0, 1);
    out = out || [0, 0, 0];
    out[0] = tmp[0]; out[1] = tmp[1]; out[2] = tmp[2];
    return out;
  };

  // ---------------------------------------------------------------------------
  // .cube files (Adobe/Resolve format). Cube LUTs operate on DISPLAY values.
  // ---------------------------------------------------------------------------

  /**
   * Parses .cube text -> { kind:'3d'|'1d', size, data(Float32Array), domainMin, domainMax, title,
   * shaper? }. A Resolve-style file that holds a 1D shaper AND a 3D cube (LUT_1D_SIZE +
   * LUT_3D_SIZE; the 1D table comes first) returns the 3D cube with
   * `shaper: { size, data, domainMin, domainMax }`; the shaper's input range is
   * LUT_1D_INPUT_RANGE (or DOMAIN_MIN/MAX), the cube's is LUT_3D_INPUT_RANGE.
   */
  L.parseCube = function (text) {
    var lines = String(text || '').split(/\r?\n/);
    var size3 = 0, size1 = 0, title = '', dmin = null, dmax = null, r1 = null, r3 = null, vals = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === '#') continue;
      var parts = line.split(/\s+/);
      var key = parts[0].toUpperCase();
      if (key === 'TITLE') { title = line.replace(/^TITLE\s+/i, '').replace(/^"|"$/g, ''); continue; }
      if (key === 'LUT_3D_SIZE') { size3 = parseInt(parts[1], 10); continue; }
      if (key === 'LUT_1D_SIZE') { size1 = parseInt(parts[1], 10); continue; }
      if (key === 'DOMAIN_MIN') { dmin = [parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]; continue; }
      if (key === 'DOMAIN_MAX') { dmax = [parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]; continue; }
      if (key === 'LUT_3D_INPUT_RANGE' || key === 'LUT_1D_INPUT_RANGE') {
        var lo = parseFloat(parts[1]), hi = parseFloat(parts[2]);
        var rg = { min: [lo, lo, lo], max: [hi, hi, hi] };
        if (key === 'LUT_3D_INPUT_RANGE') r3 = rg; else r1 = rg;
        continue;
      }
      if (/^[-+0-9.eE]/.test(parts[0]) && parts.length >= 3) {
        vals.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
      }
    }
    var dom = (dmin || dmax) ? { min: dmin || [0, 0, 0], max: dmax || [1, 1, 1] } : null;
    var unit = { min: [0, 0, 0], max: [1, 1, 1] };
    if (size3 > 1) {
      var need = size3 * size3 * size3 * 3;
      if (size1 > 1 && vals.length >= size1 * 3 + need) {
        var sr = r1 || dom || unit, cr = r3 || unit;
        return {
          kind: '3d', size: size3, data: Float32Array.from(vals.slice(size1 * 3, size1 * 3 + need)),
          domainMin: cr.min, domainMax: cr.max, title: title,
          shaper: { size: size1, data: Float32Array.from(vals.slice(0, size1 * 3)), domainMin: sr.min, domainMax: sr.max }
        };
      }
      if (vals.length < need) throw new Error('.cube: expected ' + (need / 3) + ' entries, found ' + (vals.length / 3));
      var d3 = r3 || dom || r1 || unit;
      return { kind: '3d', size: size3, data: Float32Array.from(vals.slice(0, need)), domainMin: d3.min, domainMax: d3.max, title: title };
    }
    if (size1 > 1) {
      if (vals.length < size1 * 3) throw new Error('.cube: expected ' + size1 + ' 1D entries');
      var d1 = r1 || dom || r3 || unit;
      return { kind: '1d', size: size1, data: Float32Array.from(vals.slice(0, size1 * 3)), domainMin: d1.min, domainMax: d1.max, title: title };
    }
    throw new Error('.cube: missing LUT_3D_SIZE / LUT_1D_SIZE');
  };

  /** Per-channel linear interpolation in a 1D table `t` ({ size, data, domainMin, domainMax }). */
  function sample1d(t, r, g, b, out) {
    var n1 = t.size - 1, D = t.data;
    var mn = t.domainMin || [0, 0, 0], mx = t.domainMax || [1, 1, 1];
    var x = U.clamp01((r - mn[0]) / ((mx[0] - mn[0]) || 1));
    var y = U.clamp01((g - mn[1]) / ((mx[1] - mn[1]) || 1));
    var z = U.clamp01((b - mn[2]) / ((mx[2] - mn[2]) || 1));
    for (var c = 0; c < 3; c++) {
      var f = (c === 0 ? x : (c === 1 ? y : z)) * n1, i = Math.min(n1 - 1, f | 0), u = f - i;
      out[c] = D[i * 3 + c] + (D[(i + 1) * 3 + c] - D[i * 3 + c]) * u;
    }
    return out;
  }

  /**
   * Samples a parsed cube at DISPLAY input (r,g,b) -> display output (tetrahedral for 3D).
   * A `shaper` (1D table) is applied first; its output is the cube's input.
   */
  L.sampleCube = function (cube, r, g, b, out) {
    out = out || [0, 0, 0];
    if (cube.shaper && cube.shaper.data) {
      sample1d(cube.shaper, r, g, b, out);
      r = out[0]; g = out[1]; b = out[2];
    }
    if (cube.kind === '1d') return sample1d(cube, r, g, b, out);
    var n = cube.size, n1 = n - 1, D = cube.data;
    var mn = cube.domainMin || [0, 0, 0], mx = cube.domainMax || [1, 1, 1];
    var x = U.clamp01((r - mn[0]) / ((mx[0] - mn[0]) || 1));
    var y = U.clamp01((g - mn[1]) / ((mx[1] - mn[1]) || 1));
    var z = U.clamp01((b - mn[2]) / ((mx[2] - mn[2]) || 1));
    var fr = x * n1, fg = y * n1, fb = z * n1;
    var ir = Math.min(n1 - 1, fr | 0), ig = Math.min(n1 - 1, fg | 0), ib = Math.min(n1 - 1, fb | 0);
    fr -= ir; fg -= ig; fb -= ib;
    var dR = 3, dG = 3 * n, dB = 3 * n * n, base = (ib * n + ig) * n * 3 + ir * 3;
    var c111 = base + dR + dG + dB, a1, a2, w0, w1, w2, w3;
    if (fr > fg) {
      if (fg > fb) { a1 = base + dR; a2 = base + dR + dG; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; }
      else if (fr > fb) { a1 = base + dR; a2 = base + dR + dB; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; }
      else { a1 = base + dB; a2 = base + dR + dB; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; }
    } else {
      if (fb > fg) { a1 = base + dB; a2 = base + dG + dB; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; }
      else if (fb > fr) { a1 = base + dG; a2 = base + dG + dB; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; }
      else { a1 = base + dG; a2 = base + dR + dG; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; }
    }
    for (var k = 0; k < 3; k++) out[k] = w0 * D[base + k] + w1 * D[a1 + k] + w2 * D[a2 + k] + w3 * D[c111 + k];
    return out;
  };

  /**
   * Bakes color functions into a DISPLAY-domain cube (what Photoshop's Color
   * Lookup expects): grid input is sRGB-encoded, decoded to linear, run through
   * fns, re-encoded and clamped to [0, 1].
   */
  L.bakeDisplayCube = function (fns, size, title) {
    size = size || 33;
    var data = new Float32Array(size * size * size * 3), c = new Float64Array(3), p = 0;
    for (var b = 0; b < size; b++) for (var g = 0; g < size; g++) for (var r = 0; r < size; r++) {
      c[0] = C.srgbToLinear(r / (size - 1)); c[1] = C.srgbToLinear(g / (size - 1)); c[2] = C.srgbToLinear(b / (size - 1));
      for (var k = 0; k < fns.length; k++) fns[k](c);
      data[p++] = U.clamp01(C.linearToSrgb(c[0]));
      data[p++] = U.clamp01(C.linearToSrgb(c[1]));
      data[p++] = U.clamp01(C.linearToSrgb(c[2]));
    }
    return { kind: '3d', size: size, data: data, domainMin: [0, 0, 0], domainMax: [1, 1, 1], title: title || 'ChimeraFX Look' };
  };

  /**
   * Serialises a cube to .cube text: a 3D cube (what Photoshop's Color Lookup, After Effects,
   * Final Cut and Photopea read), a 1D table, or a Resolve-style 1D shaper + 3D cube.
   */
  L.serializeCube = function (cube) {
    var out = [];
    function num(v, k, dflt) { var x = v && isFinite(v[k]) ? +v[k] : dflt; return x === Math.round(x) ? x.toFixed(1) : String(x); }
    function triple(v, dflt) { return num(v, 0, dflt) + ' ' + num(v, 1, dflt) + ' ' + num(v, 2, dflt); }
    function rows(D, count) {
      for (var i = 0; i < count; i += 3) out.push(D[i].toFixed(6) + ' ' + D[i + 1].toFixed(6) + ' ' + D[i + 2].toFixed(6));
    }
    out.push('# Created with ' + LS.NAME + ' ' + LS.VERSION);
    // One line, one quoted string: line breaks and other control characters become spaces,
    // double quotes apostrophes.
    var title = String(cube.title || '').split(/[\u0000-\u001f\u007f]+/).join(' ').replace(/"/g, "'").trim();
    out.push('TITLE "' + (title || 'ChimeraFX Look') + '"');
    var sh = cube.shaper && cube.shaper.data ? cube.shaper : null;
    if (sh) {
      // Resolve's layout; an input range is one pair for all three channels (red's is written).
      out.push('LUT_1D_SIZE ' + sh.size);
      out.push('LUT_1D_INPUT_RANGE ' + num(sh.domainMin, 0, 0) + ' ' + num(sh.domainMax, 0, 1));
      out.push('LUT_3D_SIZE ' + cube.size);
      out.push('LUT_3D_INPUT_RANGE ' + num(cube.domainMin, 0, 0) + ' ' + num(cube.domainMax, 0, 1));
      rows(sh.data, sh.size * 3);
      rows(cube.data, cube.size * cube.size * cube.size * 3);
      return out.join('\n') + '\n';
    }
    out.push((cube.kind === '1d' ? 'LUT_1D_SIZE ' : 'LUT_3D_SIZE ') + cube.size);
    out.push('DOMAIN_MIN ' + triple(cube.domainMin, 0));
    out.push('DOMAIN_MAX ' + triple(cube.domainMax, 1));
    rows(cube.data, cube.data.length);
    return out.join('\n') + '\n';
  };

  // Compact storage of LUT payloads inside look JSON: base64 of uint16-quantized
  // values in [0, 1] (scaled by 65535). Works in browsers, UXP and Node.
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToB64(bytes) {
    var out = '', i;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    var rem = bytes.length - i;
    if (rem === 1) { var n1 = bytes[i] << 16; out += B64[(n1 >> 18) & 63] + B64[(n1 >> 12) & 63] + '=='; }
    else if (rem === 2) { var n2 = (bytes[i] << 16) | (bytes[i + 1] << 8); out += B64[(n2 >> 18) & 63] + B64[(n2 >> 12) & 63] + B64[(n2 >> 6) & 63] + '='; }
    return out;
  }
  function b64ToBytes(str) {
    var lookup = {}, i;
    for (i = 0; i < 64; i++) lookup[B64[i]] = i;
    str = String(str).replace(/[^A-Za-z0-9+/]/g, '');
    var bytes = new Uint8Array(Math.floor(str.length * 3 / 4)), p = 0;
    for (i = 0; i + 3 < str.length + 3; i += 4) {
      var a = lookup[str[i]], b = lookup[str[i + 1]], c = lookup[str[i + 2]], d = lookup[str[i + 3]];
      if (a === undefined || b === undefined) break;
      var n = (a << 18) | (b << 12) | ((c || 0) << 6) | (d || 0);
      if (p < bytes.length) bytes[p++] = (n >> 16) & 255;
      if (c !== undefined && p < bytes.length) bytes[p++] = (n >> 8) & 255;
      if (d !== undefined && p < bytes.length) bytes[p++] = n & 255;
    }
    return bytes.subarray(0, p);
  }
  L.bytesToBase64 = bytesToB64;
  L.base64ToBytes = b64ToBytes;

  /**
   * Value range of a packed payload: null = the classic [0, 1] (values outside are
   * clamped), else [lo, hi]. `spec` is 'auto' (the data's own range, widened to
   * include [0, 1]), an explicit [lo, hi], or anything else for the classic range.
   */
  function packRange(D, spec) {
    var lo = 0, hi = 1;
    if (spec === 'auto') {
      for (var i = 0; i < D.length; i++) { var v = D[i]; if (v < lo) lo = v; else if (v > hi) hi = v; }   // NaN is skipped
    } else if (spec && spec.length === 2 && isFinite(spec[0]) && isFinite(spec[1]) && +spec[1] > +spec[0]) {
      lo = +spec[0]; hi = +spec[1];
    }
    return lo === 0 && hi === 1 ? null : [lo, hi];
  }
  /** A stored range if it is usable, else null (= [0, 1]). */
  function storedRange(r) {
    return r && r.length === 2 && typeof r[0] === 'number' && typeof r[1] === 'number' && isFinite(r[0]) && isFinite(r[1]) && r[1] > r[0] ? r : null;
  }
  function packValues(D, range) {
    var bytes = new Uint8Array(D.length * 2), lo = range ? range[0] : 0, k = range ? 1 / (range[1] - range[0]) : 1;
    for (var i = 0; i < D.length; i++) {
      var v = Math.round(U.clamp01((D[i] - lo) * k) * 65535);
      bytes[i * 2] = v & 255; bytes[i * 2 + 1] = v >> 8;
    }
    return bytesToB64(bytes);
  }
  function unpackValues(b64, range) {
    var bytes = b64ToBytes(b64 || ''), n = bytes.length >> 1, data = new Float32Array(n), i;
    if (!range) {
      for (i = 0; i < n; i++) data[i] = (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) / 65535;
    } else {
      var lo = range[0], k = (range[1] - range[0]) / 65535;
      for (i = 0; i < n; i++) data[i] = lo + (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) * k;
    }
    return data;
  }

  /**
   * Packs a parsed cube for JSON storage: { kind, size, title, domainMin, domainMax, b64 }
   * plus `range: [lo, hi]` when opts.range ('auto' or [lo, hi]) widens the stored range
   * beyond [0, 1], and `shaper: { size, domainMin, domainMax, b64, range? }` for a
   * Resolve-style shaper (always stored with its own range). Without opts the output is
   * exactly the classic format, which every version reads.
   */
  L.packCube = function (cube, opts) {
    var range = packRange(cube.data, opts && opts.range);
    var out = { kind: cube.kind, size: cube.size, title: cube.title || '', domainMin: cube.domainMin, domainMax: cube.domainMax, b64: packValues(cube.data, range) };
    if (range) out.range = range;
    var sh = cube.shaper;
    if (sh && sh.data && sh.data.length) {
      var sr = packRange(sh.data, 'auto');
      out.shaper = { size: sh.size, domainMin: sh.domainMin, domainMax: sh.domainMax, b64: packValues(sh.data, sr) };
      if (sr) out.shaper.range = sr;
    }
    return out;
  };
  /** Inverse of packCube (also accepts an already-unpacked cube). */
  L.unpackCube = function (packed) {
    if (!packed) return null;
    if (packed.data && packed.data.length) return packed;
    var out = { kind: packed.kind || '3d', size: packed.size, title: packed.title, domainMin: packed.domainMin || [0, 0, 0], domainMax: packed.domainMax || [1, 1, 1],
      data: unpackValues(packed.b64, storedRange(packed.range)) };
    var sh = packed.shaper;
    if (sh && typeof sh === 'object') {
      out.shaper = { size: sh.size, domainMin: sh.domainMin || [0, 0, 0], domainMax: sh.domainMax || [1, 1, 1],
        data: sh.data && sh.data.length ? sh.data : unpackValues(sh.b64, storedRange(sh.range)) };
    }
    return out;
  };
})(globalThis.ChimeraFX);
