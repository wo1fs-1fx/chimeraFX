/*
 * ChimeraFX engine — namespace + small math utilities.
 *
 * Every engine source file is a classic script wrapped in an IIFE that receives
 * the shared `ChimeraFX` namespace object (LS). Files are concatenated in
 * filename order by scripts/build.mjs into dist/chimerafx-engine.js, which runs
 * unchanged in a browser, a UXP WebView, the UXP plugin runtime and Node.
 */
(function (root) {
  'use strict';
  var LS = root.ChimeraFX || (root.ChimeraFX = {});

  LS.NAME = 'ChimeraFX';
  // scripts/build.mjs stamps package.json's version into the bundle (and the plugin manifest);
  // keep this in step with it for runs straight from the sources (CFX_ONLY).
  LS.VERSION = '0.2.11';

  var U = LS.util = {};

  U.clamp = function (x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); };
  U.clamp01 = function (x) { return x < 0 ? 0 : (x > 1 ? 1 : x); };
  U.mix = function (a, b, t) { return a + (b - a) * t; };
  U.smoothstep = function (e0, e1, x) {
    if (e0 === e1) return x < e0 ? 0 : 1;
    var t = (x - e0) / (e1 - e0);
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    return t * t * (3 - 2 * t);
  };
  U.fract = function (x) { return x - Math.floor(x); };
  U.deg2rad = function (d) { return d * Math.PI / 180; };
  U.rad2deg = function (r) { return r * 180 / Math.PI; };
  /** Wraps an angle in degrees to [0, 360). */
  U.wrapDeg = function (d) { d = d % 360; return d < 0 ? d + 360 : d; };
  /** Signed smallest difference a-b between two angles in degrees, in (-180, 180]. */
  U.angleDiff = function (a, b) {
    var d = (a - b) % 360;
    if (d > 180) d -= 360; else if (d <= -180) d += 360;
    return d;
  };
  /** NaN/Infinity-safe number coercion. */
  U.finite = function (x, fallback) {
    return (typeof x === 'number' && isFinite(x)) ? x : (fallback === undefined ? 0 : fallback);
  };

  U.now = function () {
    return (typeof performance !== 'undefined' && performance && performance.now) ? performance.now() : Date.now();
  };

  /** Short random id for tool instances (not used for rendering, so Math.random is fine). */
  U.uid = function (prefix) {
    var s = '';
    for (var i = 0; i < 8; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 36));
    return (prefix || 't') + '_' + s;
  };

  U.deepClone = function (v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };

  /** JSON.stringify with sorted object keys, so equal objects give equal strings (cache keys). */
  U.stableStringify = function stable(v) {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'number' && !isFinite(v)) return 'null';
      return JSON.stringify(v === undefined ? null : v);
    }
    if (ArrayBuffer.isView(v)) {
      // Typed arrays (e.g. LUT payloads): hash instead of serialising megabytes.
      return '"#typed:' + v.length + ':' + U.hashTyped(v) + '"';
    }
    if (Array.isArray(v)) {
      var a = [];
      for (var i = 0; i < v.length; i++) a.push(stable(v[i]));
      return '[' + a.join(',') + ']';
    }
    var keys = Object.keys(v).sort();
    var parts = [];
    for (var k = 0; k < keys.length; k++) {
      if (v[keys[k]] === undefined) continue;
      parts.push(JSON.stringify(keys[k]) + ':' + stable(v[keys[k]]));
    }
    return '{' + parts.join(',') + '}';
  };

  /** FNV-1a 32-bit hash of a string, returned as an unsigned int. */
  U.hashString = function (str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };

  /** Cheap content hash for typed arrays (samples up to ~4096 elements + length). */
  U.hashTyped = function (arr) {
    var h = 0x811c9dc5 ^ arr.length;
    var step = Math.max(1, Math.floor(arr.length / 4096));
    for (var i = 0; i < arr.length; i += step) {
      h ^= Math.round(arr[i] * 65536) | 0;
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  };

  /** Lightweight event-free logger hook; hosts may replace LS.log. */
  LS.log = function () {
    if (typeof console !== 'undefined' && console.log) console.log.apply(console, ['[ChimeraFX]'].concat([].slice.call(arguments)));
  };

  if (typeof module !== 'undefined' && module && module.exports) module.exports = LS;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
