/*
 * ChimeraFX engine — built-in LUT library (LS.lutLibrary) and camera log conversions
 * (LS.camlog).
 *
 * Built-in LUTs are small recipes evaluated at runtime, not baked tables. A look stores
 * only a reference in the `lut` tool's `lut` param,
 *     { builtin: 'teal-dusk', v: 1, title: 'Teal Dusk' }        (about 50 bytes)
 * and the tool runs the recipe exactly, at any precision. LS.lutLibrary.toCube(id, size)
 * bakes any entry into a display-domain .cube for other apps (Photoshop's Color Lookup,
 * After Effects, Final Cut, PhotoCraft, Photopea).
 *
 * Entries are registered by engine/src/luts/*.js:
 *   { id, v, name, category, kind: 'creative' | 'camera', description, and exactly one of
 *       recipe: [[toolType, params], ...]   color tools, run in order (params as in a look)
 *       build:  function () -> fn(c)        a pure color fn (linear RGB in/out, mutating c)
 *       camera: { curve, gamut }            LS.camlog ids: log frame grab -> Rec.709 display }
 *
 * Versions: an id@v never changes what it renders once shipped. A recipe that has to
 * change is registered again as v + 1 (the registry is append-only), so saved looks keep
 * rendering as they were made. Recipes follow the maths of the tools they use, so
 * tests/lut-library.test.mjs pins every id@v with golden values: a tool change that moves
 * one must either be accepted on purpose or ship with the old id@v frozen as data.
 */
(function (LS) {
  'use strict';
  var U = LS.util, C = LS.color;
  var LR = 0.2126, LG = 0.7152, LB = 0.0722;

  // ---------------------------------------------------------------------------
  // LS.camlog — camera log curves and gamuts, from each vendor's published formulas.
  // Every curve maps scene-linear reflectance x (0.18 = 18% grey card) to the curve's
  // signal and back. `legalRange: true` marks curves whose published formula is written
  // in 10-bit code values / 1023 (black at code 64 = 0 IRE); a frame grab with video
  // levels expanded to full range holds (code - 64) / 876 for those, which
  // grabToLinear() undoes. The other curves are written in that full-range signal already.
  // ---------------------------------------------------------------------------
  var CL = LS.camlog = {};
  var log10 = Math.log10, log2 = Math.log2, pow = Math.pow;

  function curve(id, name, legalRange, encode, decode) {
    return Object.freeze({ id: id, name: name, legalRange: legalRange, encode: encode, decode: decode });
  }

  var CURVES = {};
  // Sony S-Log3 (technical summary for S-Gamut3.Cine/S-Log3 and S-Gamut3/S-Log3).
  CURVES.slog3 = curve('slog3', 'S-Log3', true,
    function (x) { return x >= 0.01125 ? (420 + log10((x + 0.01) / 0.19) * 261.5) / 1023 : (x * (171.2102946929 - 95) / 0.01125 + 95) / 1023; },
    function (y) { return y >= 171.2102946929 / 1023 ? pow(10, (y * 1023 - 420) / 261.5) * 0.19 - 0.01 : (y * 1023 - 95) * 0.01125 / (171.2102946929 - 95); });
  // ARRI LogC3, EI 800, scene-linear parameters.
  (function () {
    var cut = 0.010591, a = 5.555556, b = 0.052272, c = 0.247190, d = 0.385537, e = 5.367655, f = 0.092809;
    CURVES.logc3 = curve('logc3', 'LogC3 (EI 800)', false,
      function (x) { return x > cut ? c * log10(a * x + b) + d : e * x + f; },
      function (t) { return t > e * cut + f ? (pow(10, (t - d) / c) - b) / a : (t - f) / e; });
  })();
  // ARRI LogC4.
  (function () {
    var a = (pow(2, 18) - 16) / 117.45, b = (1023 - 95) / 1023, c = 95 / 1023;
    var s = (7 * Math.LN2 * pow(2, 7 - 14 * c / b)) / (a * b), t = (pow(2, 14 * (-c / b) + 6) - 64) / a;
    CURVES.logc4 = curve('logc4', 'LogC4', false,
      function (x) { return x >= t ? (log2(a * x + 64) - 6) / 14 * b + c : (x - t) / s; },
      function (E) { return E >= 0 ? (pow(2, 14 * (E - c) / b + 6) - 64) / a : E * s + t; });
  })();
  // Panasonic V-Log (V-Log/V-Gamut reference manual).
  CURVES.vlog = curve('vlog', 'V-Log', true,
    function (x) { return x < 0.01 ? 5.6 * x + 0.125 : 0.241514 * log10(x + 0.00873) + 0.598206; },
    function (y) { return y < 0.181 ? (y - 0.125) / 5.6 : pow(10, (y - 0.598206) / 0.241514) - 0.00873; });
  // Canon Log 3, v1 form (signal in IRE; the v1.2 code-value form is the same curve,
  // (v1 * 876 + 64) / 1023). The formula's input is reflectance / 0.9.
  CURVES.clog3 = curve('clog3', 'Canon Log 3', false,
    function (X) {
      var x = X / 0.9;
      if (x < -0.014) return -0.42889912 * log10(-x * 14.98325 + 1) + 0.07623209;
      if (x <= 0.014) return 2.3069815 * x + 0.073059361;
      return 0.42889912 * log10(x * 14.98325 + 1) + 0.069886632;
    },
    function (y) {
      var x;
      if (y < 0.04076162) x = -(pow(10, (0.07623209 - y) / 0.42889912) - 1) / 14.98325;
      else if (y <= 0.105357102) x = (y - 0.073059361) / 2.3069815;
      else x = (pow(10, (y - 0.069886632) / 0.42889912) - 1) / 14.98325;
      return x * 0.9;
    });
  // Apple Log (Apple Log profile white paper).
  (function () {
    var R0 = -0.05641088, Rt = 0.01, cc = 47.28711236, beta = 0.00964052, gamma = 0.08550479, delta = 0.69336945;
    var Pt = cc * (Rt - R0) * (Rt - R0);
    CURVES.applelog = curve('applelog', 'Apple Log', false,
      function (x) { return x >= Rt ? gamma * log2(x + beta) + delta : (x >= R0 ? cc * (x - R0) * (x - R0) : 0); },
      function (P) { return P >= Pt ? pow(2, (P - delta) / gamma) - beta : (P > 0 ? Math.sqrt(P / cc) + R0 : R0); });
  })();
  // Blackmagic Film Generation 5.
  (function () {
    var A = 0.08692876065491224, B = 0.005494072432257808, Cc = 0.5300133392291939, D = 8.283605932402494, E = 0.09246575342465753;
    var cut = D * 0.005 + E;
    CURVES.bmdfilm5 = curve('bmdfilm5', 'Blackmagic Film Gen 5', false,
      function (x) { return x < 0.005 ? D * x + E : A * Math.log(x + B) + Cc; },
      function (y) { return y < cut ? (y - E) / D : Math.exp((y - Cc) / A) - B; });
  })();
  // DJI D-Log (D-Log/D-Gamut white paper; its decode constants are the published ones).
  CURVES.dlog = curve('dlog', 'D-Log', false,
    function (x) { return x <= 0.0078 ? 6.025 * x + 0.0929 : log10(x * 0.9892 + 0.0108) * 0.256663 + 0.584555; },
    function (y) { return y <= 0.14 ? (y - 0.0929) / 6.025 : (pow(10, 3.89616 * y - 2.27752) - 0.0108) / 0.9892; });
  // F-Log2 (F-Log2 Data Sheet Ver.1.1: 10-bit code 95 / 400 / 570 at 0 / 18 / 90 % reflectance).
  (function () {
    var cut1 = 0.000889, cut2 = 0.100686685370811, a = 5.555556, b = 0.064829, c = 0.245281, d = 0.384316, e = 8.799461, f = 0.092864;
    CURVES.flog2 = curve('flog2', 'F-Log2', true,
      function (x) { return x >= cut1 ? c * log10(a * x + b) + d : e * x + f; },
      function (y) { return y >= cut2 ? pow(10, (y - d) / c) / a - b / a : (y - f) / e; });
  })();
  CL.curves = Object.freeze(CURVES);

  // Gamuts: CIE xy primaries (R, G, B) and white point.
  var D65 = [0.3127, 0.3290];
  function gamut(id, name, primaries, white) { return Object.freeze({ id: id, name: name, primaries: primaries, white: white || D65 }); }
  CL.gamuts = Object.freeze({
    rec709: gamut('rec709', 'Rec.709', [[0.64, 0.33], [0.30, 0.60], [0.15, 0.06]]),
    sgamut3cine: gamut('sgamut3cine', 'S-Gamut3.Cine', [[0.766, 0.275], [0.225, 0.800], [0.089, -0.087]]),
    sgamut3: gamut('sgamut3', 'S-Gamut3', [[0.730, 0.280], [0.140, 0.855], [0.100, -0.050]]),
    awg3: gamut('awg3', 'ARRI Wide Gamut 3', [[0.6840, 0.3130], [0.2210, 0.8480], [0.0861, -0.1020]]),
    awg4: gamut('awg4', 'ARRI Wide Gamut 4', [[0.7347, 0.2653], [0.1424, 0.8576], [0.0991, -0.0308]]),
    vgamut: gamut('vgamut', 'V-Gamut', [[0.730, 0.280], [0.165, 0.840], [0.100, -0.030]]),
    cinemagamut: gamut('cinemagamut', 'Cinema Gamut', [[0.740, 0.270], [0.170, 1.140], [0.080, -0.100]]),
    rec2020: gamut('rec2020', 'Rec.2020', [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]]),
    bmdwg5: gamut('bmdwg5', 'Blackmagic Wide Gamut Gen 5', [[0.7177215, 0.3171181], [0.2280410, 0.8615690], [0.1005841, -0.0820452]], [0.3127170, 0.3290312]),
    dgamut: gamut('dgamut', 'D-Gamut', [[0.71, 0.31], [0.21, 0.88], [0.09, -0.08]]),
    fgamut: gamut('fgamut', 'F-Gamut', [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]])
  });

  function inv3(m) {
    var a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8];
    var A = e * i - f * h, B = -(d * i - f * g), Cc = d * h - e * g, det = a * A + b * B + c * Cc;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
      Cc / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }
  function mul3(A, B) {
    var M = [];
    for (var r = 0; r < 3; r++) for (var c = 0; c < 3; c++) M.push(A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]);
    return M;
  }
  /** Normalized primary matrix (linear RGB -> CIE XYZ, Y of white = 1) of a gamut. */
  function npm(gm) {
    function xyz(p) { return [p[0] / p[1], 1, (1 - p[0] - p[1]) / p[1]]; }
    var R = xyz(gm.primaries[0]), G = xyz(gm.primaries[1]), B = xyz(gm.primaries[2]), W = xyz(gm.white);
    var P = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]], Pi = inv3(P);
    var S = [Pi[0] * W[0] + Pi[1] * W[1] + Pi[2] * W[2], Pi[3] * W[0] + Pi[4] * W[1] + Pi[5] * W[2], Pi[6] * W[0] + Pi[7] * W[1] + Pi[8] * W[2]];
    return [P[0] * S[0], P[1] * S[1], P[2] * S[2], P[3] * S[0], P[4] * S[1], P[5] * S[2], P[6] * S[0], P[7] * S[1], P[8] * S[2]];
  }
  var matMemo = Object.create(null);
  /**
   * 3x3 matrix (row-major) from a gamut's linear RGB to linear Rec.709 / sRGB. Rows are
   * normalized so white maps to exactly (1, 1, 1) (absorbs white points a hair off D65).
   */
  CL.matrixTo709 = function (gamutId) {
    if (matMemo[gamutId]) return matMemo[gamutId].slice();
    var gm = Object.prototype.hasOwnProperty.call(CL.gamuts, gamutId) ? CL.gamuts[gamutId] : null;
    if (!gm) return null;
    var M = mul3(inv3(npm(CL.gamuts.rec709)), npm(gm));
    for (var r = 0; r < 3; r++) {
      var s = M[r * 3] + M[r * 3 + 1] + M[r * 3 + 2];
      M[r * 3] /= s; M[r * 3 + 1] /= s; M[r * 3 + 2] /= s;
    }
    matMemo[gamutId] = M;
    return M.slice();
  };

  function curveOf(id) { return Object.prototype.hasOwnProperty.call(CURVES, id) ? CURVES[id] : null; }
  /** Frame-grab value v (display 0..1, video levels expanded to full range) -> scene-linear reflectance. */
  CL.grabToLinear = function (curveId, v) {
    var cv = curveOf(curveId);
    if (!cv) return NaN;
    v = v > 0 ? (v < 1 ? v : 1) : 0;
    return cv.decode(cv.legalRange ? (v * 876 + 64) / 1023 : v);
  };
  /** Inverse of grabToLinear (for tests and tools): reflectance -> frame-grab value. */
  CL.linearToGrab = function (curveId, x) {
    var cv = curveOf(curveId);
    if (!cv) return NaN;
    var y = cv.encode(x);
    return cv.legalRange ? (y * 1023 - 64) / 876 : y;
  };

  /**
   * Color fn (linear in -> linear out) that turns a frame grab of log footage into Rec.709
   * display color like the rest of the app: the pixel's display value is the log signal
   * (clamped to 0..1) -> decode -> gamut -> Rec.709 -> negative channels pulled toward
   * luma (hue and luma kept) -> the Film Stock tool's 'Neutral Negative' rendering
   * (18% grey -> display 0.46, a soft shoulder for the highlights).
   */
  CL.toDisplayFn = function (curveId, gamutId) {
    var cv = curveOf(curveId), M = CL.matrixTo709(gamutId);
    if (!cv) throw new Error('camlog: unknown curve ' + curveId);
    if (!M) throw new Error('camlog: unknown gamut ' + gamutId);
    var film = LS.getTool && LS.getTool('filmStock');
    if (!film || !film.color) throw new Error('camlog: the filmStock tool is not loaded');
    var render = film.color(LS.params.normalize(film, { stock: 'neutral', strength: 1, exposure: 0 }), Object.create(LS.makeContext(1000, 1000)));
    var dec = cv.decode, legal = cv.legalRange, s = [0, 0, 0];
    var m0 = M[0], m1 = M[1], m2 = M[2], m3 = M[3], m4 = M[4], m5 = M[5], m6 = M[6], m7 = M[7], m8 = M[8];
    return function (c) {
      for (var k = 0; k < 3; k++) {
        var v = C.linearToSrgb(c[k]);
        v = v > 0 ? (v < 1 ? v : 1) : 0;
        s[k] = dec(legal ? (v * 876 + 64) / 1023 : v);
      }
      var r = m0 * s[0] + m1 * s[1] + m2 * s[2], g = m3 * s[0] + m4 * s[1] + m5 * s[2], b = m6 * s[0] + m7 * s[1] + m8 * s[2];
      var Y = LR * r + LG * g + LB * b, t = 1;
      if (!(Y > 0)) Y = 0;
      if (r < 0) t = Math.min(t, Y / (Y - r));
      if (g < 0) t = Math.min(t, Y / (Y - g));
      if (b < 0) t = Math.min(t, Y / (Y - b));
      if (t < 1) { r = Y + (r - Y) * t; g = Y + (g - Y) * t; b = Y + (b - Y) * t; }
      c[0] = r; c[1] = g; c[2] = b;
      render(c);
    };
  };

  // ---------------------------------------------------------------------------
  // LS.lutLibrary — the registry.
  // ---------------------------------------------------------------------------
  var LIB = LS.lutLibrary = {};
  LIB.CATEGORIES = Object.freeze(['Film Print', 'Cinematic', 'Soft & Vintage', 'Mono', 'Camera Log']);
  LIB.KINDS = Object.freeze(['creative', 'camera']);
  LIB.MAX_NAME = 40;
  LIB.DEFAULT_CUBE_SIZE = 33;
  var ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  var recs = Object.create(null);    // 'id@v' -> { entry, recipe, build, camera, fns }
  var byId = Object.create(null);    // id -> [entry, ...] ascending v
  var idOrder = [];                  // ids in first-registration order

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /**
   * Registers a built-in LUT (see the file header for the entry shape). Throws on an
   * invalid entry or a duplicate id@v. `version` is accepted as an alias of `v`.
   */
  LIB.register = function (def) {
    if (!def || typeof def !== 'object') throw new Error('lutLibrary.register: expected an entry object');
    var id = def.id, v = def.v !== undefined ? def.v : def.version;
    var where = 'lutLibrary.register(' + JSON.stringify(id) + '): ';
    if (typeof id !== 'string' || !ID_RE.test(id) || id.length > 48) throw new Error(where + 'id must be lowercase a-z / 0-9 words joined by "-", at most 48 characters');
    if (typeof v !== 'number' || !(v >= 1) || v !== Math.floor(v)) throw new Error(where + 'v must be an integer >= 1');
    if (recs[id + '@' + v]) throw new Error(where + id + '@' + v + ' is already registered (a shipped id@v never changes: register v + 1)');
    if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > LIB.MAX_NAME) throw new Error(where + 'name must be 1-' + LIB.MAX_NAME + ' characters');
    if (LIB.CATEGORIES.indexOf(def.category) < 0) throw new Error(where + 'category must be one of ' + LIB.CATEGORIES.join(', '));
    if (LIB.KINDS.indexOf(def.kind) < 0) throw new Error(where + 'kind must be ' + LIB.KINDS.join(' or '));
    if (typeof def.description !== 'string' || def.description.trim().length < 30) throw new Error(where + 'description must be a sentence (30+ characters)');
    var count = (def.recipe !== undefined ? 1 : 0) + (def.build !== undefined ? 1 : 0) + (def.camera !== undefined ? 1 : 0);
    if (count !== 1) throw new Error(where + 'give exactly one of recipe, build or camera');
    if ((def.kind === 'camera') !== (def.camera !== undefined)) throw new Error(where + "kind 'camera' goes with a camera spec, and only with one");
    if ((def.kind === 'camera') !== (def.category === 'Camera Log')) throw new Error(where + "camera entries, and only those, go in 'Camera Log'");
    var rec = { entry: null, recipe: null, build: null, camera: null, fns: null };
    var entry = { id: id, v: v, name: def.name, category: def.category, kind: def.kind, description: def.description };
    if (def.recipe !== undefined) {
      if (!Array.isArray(def.recipe) || !def.recipe.length) throw new Error(where + 'recipe must be a non-empty list of [toolType, params]');
      def.recipe.forEach(function (step, i) {
        if (!Array.isArray(step) || typeof step[0] !== 'string' || !step[0] ||
            (step[1] !== undefined && (step[1] === null || typeof step[1] !== 'object' || Array.isArray(step[1])))) {
          throw new Error(where + 'recipe step ' + i + ' must be [toolType, params]');
        }
      });
      rec.recipe = deepFreeze(def.recipe.map(function (s) { return [s[0], U.deepClone(s[1] || {})]; }));
      entry.recipe = rec.recipe;
    } else if (def.build !== undefined) {
      if (typeof def.build !== 'function') throw new Error(where + 'build must be a function returning a color fn');
      rec.build = def.build;
    } else {
      var cam = def.camera;
      if (!cam || !curveOf(cam.curve) || !own(CL.gamuts, cam.gamut)) throw new Error(where + 'camera needs a known LS.camlog curve and gamut');
      rec.camera = { curve: cam.curve, gamut: cam.gamut };
      entry.camera = Object.freeze({ curve: cam.curve, gamut: cam.gamut });
    }
    rec.entry = Object.freeze(entry);
    recs[id + '@' + v] = rec;
    if (!byId[id]) { byId[id] = []; idOrder.push(id); }
    byId[id].push(rec.entry);
    byId[id].sort(function (a, b) { return a.v - b.v; });
    return rec.entry;
  };

  /** Entry id@v (the latest version when v is omitted), or null. Entries are frozen. */
  LIB.get = function (id, v) {
    if (v === undefined || v === null) return LIB.latest(id);
    var rec = typeof id === 'string' ? recs[id + '@' + v] : null;
    return rec ? rec.entry : null;
  };
  /** Newest registered version of `id`, or null. */
  LIB.latest = function (id) {
    var list = typeof id === 'string' && own(byId, id) ? byId[id] : null;
    return list ? list[list.length - 1] : null;
  };
  /** Every registered version of `id`, oldest first. */
  LIB.versions = function (id) { return typeof id === 'string' && own(byId, id) ? byId[id].slice() : []; };

  /**
   * The latest version of every built-in, grouped by category in CATEGORIES order (stable
   * within a category). opts: { category, kind } filters.
   */
  LIB.list = function (opts) {
    opts = opts || {};
    var out = [];
    idOrder.forEach(function (id, i) {
      var e = LIB.latest(id);
      if (opts.category && e.category !== opts.category) return;
      if (opts.kind && e.kind !== opts.kind) return;
      out.push({ e: e, i: i });
    });
    out.sort(function (a, b) { return (LIB.CATEGORIES.indexOf(a.e.category) - LIB.CATEGORIES.indexOf(b.e.category)) || (a.i - b.i); });
    return out.map(function (x) { return x.e; });
  };
  /** Categories that hold at least one built-in, in CATEGORIES order. */
  LIB.categories = function () {
    var used = {};
    idOrder.forEach(function (id) { used[LIB.latest(id).category] = true; });
    return LIB.CATEGORIES.filter(function (c) { return used[c]; });
  };

  /** True for a built-in reference ({ builtin: 'id', ... }) as stored in a look. */
  LIB.isRef = function (value) {
    return !!value && typeof value === 'object' && typeof value.builtin === 'string' && value.builtin.length > 0;
  };
  /**
   * Reference to store in a look: { builtin, v, title }. `id` may also be an entry; v
   * defaults to the latest version. Null for an unknown id@v.
   */
  LIB.ref = function (id, v) {
    if (id && typeof id === 'object') { if (v === undefined) v = id.v; id = id.id; }
    var e = LIB.get(id, v);
    return e ? { builtin: e.id, v: e.v, title: e.name } : null;
  };

  function hasPayload(value) {
    return (typeof value.b64 === 'string' && value.b64.length > 0) || !!(value.data && value.data.length);
  }
  var recipeCtx = null;
  /** The color fns of a record, compiled once per id@v. Throws if a tool is missing. */
  function compile(rec) {
    if (rec.fns) return rec.fns;
    var fns = [];
    if (rec.recipe) {
      if (!recipeCtx) recipeCtx = LS.makeContext(1000, 1000, { quality: 'final' });
      rec.recipe.forEach(function (step) {
        var def = LS.getTool(step[0]);
        if (!def) throw new Error('lutLibrary: ' + rec.entry.id + ' needs the ' + step[0] + ' tool, which is not loaded');
        if (def.kind !== 'color') throw new Error('lutLibrary: ' + rec.entry.id + ': ' + step[0] + ' is not a color tool');
        var p = LS.params.normalize(def, step[1]);
        if (def.isIdentity && def.isIdentity(p)) return;
        var tctx = Object.create(recipeCtx);
        tctx.seed = 0;
        fns.push(def.color(p, tctx));
      });
    } else if (rec.build) {
      var f = rec.build();
      fns = typeof f === 'function' ? [f] : f;
      if (!Array.isArray(fns) || !fns.every(function (x) { return typeof x === 'function'; })) throw new Error('lutLibrary: ' + rec.entry.id + ': build() must return a color fn');
    } else {
      fns = [CL.toDisplayFn(rec.camera.curve, rec.camera.gamut)];
    }
    rec.fns = fns;
    return fns;
  }

  /**
   * What a `lut` param value renders with: { entry, fns, exact } or null.
   *  1. the exact id@v                                   -> exact: true
   *  2. not available but the value embeds a cube (b64)  -> null (the lut tool renders the copy)
   *  3. a newer v than this build has, or no valid v     -> the latest version, exact: false
   *  4. anything else (unknown id, a tool not loaded)    -> null ("Missing LUT")
   * A plain id string resolves like ref(id). `fns` are shared: call them, never change them.
   */
  LIB.resolve = function (value) {
    var ref = typeof value === 'string' ? LIB.ref(value) : value;
    if (!LIB.isRef(ref) || !own(byId, ref.builtin)) return null;
    var v = Number(ref.v), pinned = v >= 1 && v === Math.floor(v);
    var rec = pinned ? recs[ref.builtin + '@' + v] : null, exact = !!rec;
    if (!rec) {
      if (hasPayload(ref)) return null;
      var top = LIB.latest(ref.builtin);
      if (pinned && v < top.v) return null;
      rec = recs[top.id + '@' + top.v];
    }
    var fns;
    try { fns = compile(rec); } catch (e) { return null; }
    return { entry: rec.entry, fns: fns, exact: exact };
  };

  /**
   * UI status of a `lut` param value: { state, entry, title }.
   *  'none'      no LUT
   *  'builtin'   a built-in this build has (entry = what renders)
   *  'newer'     made with a newer version of the built-in; renders with this build's latest
   *  'fallback'  a built-in this build lacks, rendered from the cube embedded in the value
   *  'missing'   a built-in this build lacks and no embedded cube: renders as no LUT
   *  'custom'    a loaded .cube (packed or unpacked cube object; validity not checked)
   */
  LIB.describe = function (value) {
    if (value === null || value === undefined || value === '') return { state: 'none', entry: null, title: '' };
    if (!LIB.isRef(value)) return { state: 'custom', entry: null, title: value && typeof value.title === 'string' ? value.title : '' };
    var res = LIB.resolve(value);
    if (res) return { state: Number(value.v) > res.entry.v ? 'newer' : 'builtin', entry: res.entry, title: res.entry.name };
    var title = typeof value.title === 'string' && value.title ? value.title : value.builtin;
    return { state: hasPayload(value) ? 'fallback' : 'missing', entry: null, title: title };
  };

  /**
   * Bakes a built-in (id, ref or entry) into a display-domain 3D cube
   * ({ kind, size, data, domainMin, domainMax, title }) for LS.lut.serializeCube. size
   * defaults to 33 (After Effects reads up to 64). Null when it cannot be resolved.
   */
  LIB.toCube = function (idOrRef, size) {
    var ref = idOrRef && typeof idOrRef === 'object' && !LIB.isRef(idOrRef) && typeof idOrRef.id === 'string' ? LIB.ref(idOrRef) : idOrRef;
    var res = LIB.resolve(ref);
    if (!res) return null;
    var n = Math.round(Number(size) || LIB.DEFAULT_CUBE_SIZE);
    n = n < 2 ? 2 : (n > 129 ? 129 : n);
    return LS.lut.bakeDisplayCube(res.fns, n, res.entry.name);
  };
  /** .cube file text of a built-in (see toCube), or null. */
  LIB.toCubeText = function (idOrRef, size) {
    var cube = LIB.toCube(idOrRef, size);
    return cube ? LS.lut.serializeCube(cube) : null;
  };

  /**
   * A `lut` value for look files that travel to other builds: a built-in reference plus a
   * baked copy of its cube ({ builtin, v, title, kind, size, domainMin, domainMax, b64 }),
   * so a build without this id@v still renders it (rule 2 of resolve). Anything else, or a
   * reference this build cannot resolve exactly, is returned unchanged.
   */
  LIB.portable = function (value, size) {
    var res = LIB.isRef(value) && !hasPayload(value) ? LIB.resolve(value) : null;
    if (!res || !res.exact) return value;
    var out = LS.lut.packCube(LIB.toCube(value, size || LIB.DEFAULT_CUBE_SIZE));
    out.builtin = value.builtin; out.v = res.entry.v; out.title = typeof value.title === 'string' && value.title ? value.title : res.entry.name;
    return out;
  };
  /**
   * The bare reference { builtin, v, title } when this build renders the value's id@v
   * exactly (drops a portable copy before a look goes to XMP, My Looks or undo history);
   * anything else is returned unchanged.
   */
  LIB.compact = function (value) {
    var res = LIB.isRef(value) ? LIB.resolve(value) : null;
    if (!res || !res.exact) return value;
    return { builtin: value.builtin, v: res.entry.v, title: typeof value.title === 'string' && value.title ? value.title : res.entry.name };
  };
})(globalThis.ChimeraFX);
