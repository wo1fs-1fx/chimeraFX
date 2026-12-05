// Built-in LUT library (engine/src/core/72-lutlib.js, engine/src/luts/*) and the .cube
// core it relies on (engine/src/core/70-lut3d.js): registry rules, every creative entry
// (non-identity, finite, monotone, distinct), golden values per id@v, the published
// camera log curves and gamuts, .cube export, and Resolve-style shaper cubes.
//
// GOLDEN pins what every shipped id@v renders. Recipes follow the maths of the tools they
// use, so a tool change can move a built-in that saved looks rely on. If a golden test
// fails, either the change is a bug, or it is deliberate: then freeze the old id@v (bake
// it as data) or accept the new output for that id@v knowingly, and print fresh values with
//   CFX_PRINT_LUT_GOLDENS=1 node --test tests/lut-library.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine, makeScene, isolatedFiles } from './_load.mjs';

const LS = loadEngine();
const LIB = LS.lutLibrary, CL = LS.camlog, C = LS.color;
const SHIPPED = LIB.list();                     // captured before any test registers more
const CREATIVE = SHIPPED.filter((e) => e.kind === 'creative');
const CAMERA = SHIPPED.filter((e) => e.kind === 'camera');
const ISO = isolatedFiles().length > 0;
const skipTools = ISO && 'isolated mode (CFX_ONLY) loads only some tools';
const skipFilm = !LS.getTool('filmStock') && 'the filmStock tool is not loaded';

const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const clamp01 = (x) => Math.min(1, Math.max(0, x));
function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), Cc = d * h - e * g, det = a * A + b * B + c * Cc;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    Cc / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
const mulv = (M, v) => [0, 1, 2].map((r) => M[r * 3] * v[0] + M[r * 3 + 1] * v[1] + M[r * 3 + 2] * v[2]);

/** The lut tool's color fn for a built-in (what users get), applied to a DISPLAY triplet. */
function lutTool(e, extra) {
  const d = LS.getTool('lut');
  const fn = d.color(LS.params.normalize(d, Object.assign({ lut: LIB.ref(e.id, e.v) }, extra)), Object.create(LS.makeContext(1000, 1000)));
  return (disp) => { const c = disp.map((v) => C.toLinear(v)); fn(c); return c.map((v) => C.toDisplay(v)); };
}

// Display probes for creative entries: black, greys, white, skin, sky, foliage, primaries.
const PROBES = [[0, 0, 0], [0.1, 0.1, 0.1], [0.4613, 0.4613, 0.4613], [0.8, 0.8, 0.8], [1, 1, 1], [0.87, 0.67, 0.55],
  [0.35, 0.55, 0.85], [0.3, 0.5, 0.2], [0.9, 0.1, 0.1], [0.1, 0.15, 0.8], [0.95, 0.85, 0.2], [0.1, 0.7, 0.75]];
// Scene-linear Rec.709 colors for camera entries, recorded the way the camera would:
// black, a grey ramp (2% ... 250%), skin, sky, foliage, a red and a blue.
const SCENE = [[0, 0, 0], [0.02, 0.02, 0.02], [0.09, 0.09, 0.09], [0.18, 0.18, 0.18], [0.45, 0.45, 0.45], [0.9, 0.9, 0.9],
  [2.5, 2.5, 2.5], [0.45, 0.27, 0.19], [0.12, 0.2, 0.42], [0.06, 0.11, 0.03], [0.5, 0.05, 0.04], [0.03, 0.04, 0.35]];
function grabOf(e, lin709) {
  const cam = mulv(inv3(CL.matrixTo709(e.camera.gamut)), lin709);
  return cam.map((x) => clamp01(CL.linearToGrab(e.camera.curve, x)));
}
const probesFor = (e) => (e.kind === 'camera' ? SCENE.map((s) => grabOf(e, s)) : PROBES);
const fingerprint = (e) => { const f = lutTool(e); return probesFor(e).map((p) => f(p).map((v) => +v.toFixed(4))); };

// Words that must not appear in any built-in name or description (docs/RESEARCH-NOTES.md;
// the same lists as the reference-look and UI naming tests).
const BANNED = new RegExp('\\b(' + [
  'magic\\s*bullet', 'red\\s*giant', 'maxon', 'colorista', 'mojo', 'cosmo', 'looks\\s*builder', 'photolooks', 'look\\s*theater',
  'kodak', 'fuji(film)?', 'vision\\s*3', 'portra', 'ektachrome', 'velvia', 'kodachrome', 'technicolor', 'cinestill', 'polaroid',
  'lomo(graphy)?', 'instagram', 'tiffen', 'pro-?\\s?mist', 'glimmerglass', 'MBL26', 'GFXr',
  'call\\s*of\\s*duty', 'modern\\s*warfare', 'black\\s*ops', 'warzone', 'battlefield', 'medal\\s*of\\s*honor', 'counter-?strike',
  'spec\\s*ops', 'ghost\\s*recon', 'rainbow\\s*six', 'matrix', 'blade\\s*runner', 'sin\\s*city', 'mad\\s*max', 'transformers'
].join('|') + ')\\b', 'i');

// ---------------------------------------------------------------------------
// Golden values: display output of the lut tool at the probes, per id@v (1e-3 tolerance).
// ---------------------------------------------------------------------------
const GOLDEN = {
  'dense-print@1': [[0,0.006,0.027],[0.0576,0.0767,0.0935],[0.4487,0.4508,0.4513],[0.858,0.8454,0.8256],[1,1,0.967],[0.8974,0.6432,0.448],[0.2053,0.4719,0.8584],[0.1917,0.482,0.092],[0.801,0.0305,0.0413],[0.0279,0.081,0.8196],[0.7833,0.6709,0],[0,0.6046,0.6664]],
  'warm-print@1': [[0.0086,0.0053,0.002],[0.0972,0.0928,0.0871],[0.4793,0.4625,0.4347],[0.8446,0.8112,0.7446],[0.9597,0.936,0.879],[0.9018,0.6827,0.5069],[0.3526,0.5519,0.8068],[0.302,0.5025,0.1697],[0.9335,0.0984,0.0757],[0.0933,0.1398,0.7848],[0.9436,0.8563,0.1448],[0.0831,0.7064,0.712]],
  'cool-print@1': [[0,0.0028,0.0084],[0.0504,0.0677,0.0942],[0.4308,0.4618,0.4967],[0.8015,0.8493,0.8849],[0.9015,0.9406,0.968],[0.8602,0.7063,0.5888],[0.2996,0.563,0.9324],[0.2395,0.5104,0.2063],[0.8933,0.0716,0.0856],[0.0563,0.1069,0.8995],[0.8939,0.8882,0.1819],[0.0133,0.7471,0.8371]],
  'skip-bleach@1': [[0,0,0],[0.0671,0.0671,0.0671],[0.4618,0.4618,0.4618],[0.8529,0.8529,0.8529],[1,1,1],[0.8515,0.7461,0.6829],[0.4618,0.5791,0.7545],[0.3546,0.477,0.2935],[0.7278,0.2358,0.2358],[0.1324,0.1593,0.5243],[0.9424,0.8945,0.5828],[0.3685,0.7204,0.7481]],
  'reversal-pop@1': [[0,0,0],[0.0382,0.0403,0.0393],[0.4513,0.4616,0.4725],[0.9224,0.9361,0.9623],[0.9955,0.9962,0.9977],[1,0.7494,0.5702],[0.302,0.5833,1],[0.1957,0.5395,0.0487],[1,0.0359,0.0352],[0.033,0.0861,1],[1,0.977,0.0612],[0,0.8085,0.9179]],
  'cross-chem@1': [[0,0.02,0.072],[0.0423,0.0845,0.177],[0.432,0.4942,0.4502],[0.9104,0.9268,0.5966],[0.9995,0.9998,0.7075],[0.974,0.7688,0.4746],[0.2509,0.6204,0.7022],[0.1995,0.5584,0.2192],[0.98,0.0802,0.1561],[0.029,0.129,0.7526],[0.99,0.9553,0.1782],[0.02,0.8221,0.627]],
  'teal-dusk@1': [[0,0,0],[0.0067,0.0863,0.1287],[0.4188,0.472,0.497],[0.879,0.8215,0.779],[1,1,0.9998],[0.9277,0.6939,0.5169],[0.3283,0.6634,0.8807],[0.2006,0.515,0.1532],[0.928,0.2327,0.0032],[0.0069,0.3067,0.8378],[0.9791,0.7596,0],[0.0014,0.6646,0.7847]],
  'amber-noon@1': [[0,0,0],[0.0895,0.0627,0.0411],[0.5178,0.4513,0.3655],[0.9116,0.8336,0.7088],[1,0.9969,0.9415],[0.9473,0.6978,0.4664],[0.4103,0.5783,0.7692],[0.3416,0.4954,0.0849],[0.9091,0.153,0.0468],[0.1087,0.1744,0.7485],[0.9994,0.8772,0.2385],[0.2584,0.7393,0.6747]],
  'steel-blue@1': [[0,0,0],[0.035,0.0628,0.1028],[0.4126,0.4678,0.537],[0.8036,0.8628,0.9199],[0.9859,1,1],[0.8351,0.749,0.7045],[0.3466,0.5794,0.8863],[0.2617,0.498,0.3051],[0.8293,0.2875,0.269],[0.062,0.1864,0.733],[0.9103,0.9164,0.5103],[0.2731,0.7276,0.8297]],
  'sodium-night@1': [[0.0047,0.0102,0.0204],[0.0805,0.1077,0.1467],[0.457,0.4613,0.4804],[0.812,0.7828,0.7606],[0.9512,0.911,0.8695],[0.8575,0.6567,0.524],[0.3767,0.5501,0.8283],[0.3097,0.4973,0.2176],[0.8362,0.0951,0.1085],[0.0946,0.1539,0.8191],[0.9096,0.8224,0.0686],[0.1967,0.692,0.7535]],
  'emerald-night@1': [[0.0002,0.0044,0.0002],[0.0469,0.0763,0.0582],[0.4429,0.4694,0.4365],[0.8397,0.8474,0.8163],[1,1,0.9842],[0.8882,0.7227,0.5766],[0.3466,0.5786,0.8208],[0.2768,0.5078,0.198],[0.8883,0.1989,0.1491],[0.06,0.1726,0.7369],[0.9612,0.896,0.3333],[0.2216,0.7345,0.7453]],
  'golden-hour@1': [[0,0,0],[0.1224,0.0939,0.0737],[0.5236,0.4481,0.3644],[0.8903,0.7802,0.6319],[0.9908,0.9141,0.8018],[0.9244,0.639,0.3916],[0.4291,0.5546,0.7259],[0.3643,0.4894,0.091],[0.8846,0.0576,0.009],[0.1407,0.1694,0.7602],[0.9453,0.8202,0.0125],[0.2235,0.7041,0.6384]],
  'graphite@1': [[0,0,0],[0.0258,0.0326,0.047],[0.4529,0.46,0.4699],[0.9369,0.9339,0.923],[0.9837,0.9819,0.9748],[0.9447,0.7856,0.6204],[0.3763,0.6,0.8986],[0.2851,0.5077,0.2442],[0.8991,0.3014,0.247],[0.0656,0.2485,0.8436],[0.9721,0.9586,0.4293],[0.3838,0.8112,0.8511]],
  'seventies-fade@1': [[0.1159,0.1092,0.1001],[0.2266,0.2215,0.2131],[0.5249,0.5136,0.4903],[0.783,0.7583,0.7077],[0.9054,0.8779,0.8145],[0.8251,0.6727,0.5576],[0.4454,0.5734,0.7233],[0.4049,0.5362,0.3055],[0.817,0.2466,0.2256],[0.2292,0.2633,0.6818],[0.8784,0.7952,0.3227],[0.2545,0.6688,0.666]],
  'matte-pastel@1': [[0.0763,0.0782,0.1018],[0.168,0.1701,0.1955],[0.5168,0.4995,0.5046],[0.8421,0.8085,0.7955],[1,1,1],[0.8792,0.6965,0.5957],[0.4504,0.5836,0.8204],[0.3884,0.5302,0.3019],[0.8628,0.2899,0.2651],[0.1941,0.2694,0.7492],[0.964,0.8542,0.3796],[0.3439,0.712,0.7438]],
  'rose-haze@1': [[0.04,0.04,0.04],[0.1422,0.1304,0.155],[0.5117,0.4716,0.4787],[0.8461,0.7891,0.7723],[0.9217,0.9217,0.9217],[0.882,0.6624,0.5319],[0.4305,0.5577,0.8316],[0.3667,0.5111,0.2308],[0.8785,0.0858,0.1268],[0.159,0.169,0.8098],[0.9195,0.8286,0.0805],[0.2496,0.706,0.7472]],
  'two-strip-teal@1': [[0,0,0],[0.1,0.1,0.1],[0.4613,0.4613,0.4613],[0.8,0.8,0.8],[1,1,1],[0.9051,0.6475,0.6306],[0.2951,0.588,0.6414],[0.358,0.4746,0.4419],[0.9,0.1,0.1],[0.0457,0.2868,0.4295],[1.0941,0.7671,0.7019],[0.0965,0.7042,0.7119]],
  'mono-neutral@1': [[0,0,0],[0.0836,0.0836,0.0836],[0.4615,0.4615,0.4615],[0.822,0.822,0.822],[1,1,1],[0.7481,0.7481,0.7481],[0.5578,0.5578,0.5578],[0.4223,0.4223,0.4223],[0.538,0.538,0.538],[0.3015,0.3015,0.3015],[0.864,0.864,0.864],[0.6196,0.6196,0.6196]],
  'mono-red@1': [[0,0,0],[0.0547,0.0547,0.0547],[0.4618,0.4618,0.4618],[0.8649,0.8649,0.8649],[1,1,1],[0.9001,0.9001,0.9001],[0.3371,0.3371,0.3371],[0.3348,0.3348,0.3348],[0.88,0.88,0.88],[0,0,0],[0.9787,0.9787,0.9787],[0.3002,0.3002,0.3002]],
  'warm-mono@1': [[0.091,0.0627,0.0376],[0.1507,0.1211,0.0929],[0.4663,0.4302,0.3842],[0.8032,0.7636,0.6998],[0.9624,0.9216,0.8494],[0.7653,0.7261,0.6642],[0.499,0.4625,0.4148],[0.4273,0.3917,0.3478],[0.6233,0.5854,0.531],[0.2238,0.1918,0.1591],[0.8779,0.8377,0.77],[0.5602,0.5229,0.4719]],
  'cool-mono@1': [[0.0433,0.09,0.14],[0.1286,0.1721,0.2192],[0.4147,0.4585,0.4991],[0.7236,0.7615,0.7881],[0.9167,0.95,0.9667],[0.7215,0.7595,0.7862],[0.3994,0.4435,0.4846],[0.3575,0.4022,0.445],[0.6481,0.6876,0.7179],[0.1454,0.1892,0.2361],[0.8306,0.866,0.8872],[0.4201,0.4639,0.5042]],
  'slog3-sgamut3cine-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'slog3-sgamut3-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'logc3-awg3-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'logc4-awg4-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'vlog-vgamut-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'clog3-cinemagamut-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'applelog-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'bmdfilm5-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'dlog-dgamut-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]],
  'flog2-fgamut-709@1': [[0,0,0],[0.1428,0.1428,0.1428],[0.3278,0.3278,0.3278],[0.4614,0.4614,0.4614],[0.7107,0.7107,0.7107],[0.9339,0.9339,0.9339],[0.9959,0.9959,0.9959],[0.7157,0.5587,0.469],[0.3746,0.4856,0.6968],[0.2635,0.3639,0.176],[0.7621,0.2373,0.2086],[0.1797,0.213,0.6481]]
};

// ---------------------------------------------------------------------------
// The shipped library
// ---------------------------------------------------------------------------
test('the library: ids, versions, names, categories and descriptions', () => {
  assert.ok(CREATIVE.length >= 20, `at least 20 creative LUTs (found ${CREATIVE.length})`);
  assert.equal(CAMERA.length, 10, 'ten camera log conversions');
  assert.deepEqual(LIB.categories(), ['Film Print', 'Cinematic', 'Soft & Vintage', 'Mono', 'Camera Log']);
  assert.deepEqual([...LIB.CATEGORIES], LIB.categories());
  const ids = new Set(), names = new Set();
  for (const e of SHIPPED) {
    assert.match(e.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${e.id}: id`);
    assert.ok(!/chimera|cfx|gfxr/i.test(e.id), `${e.id}: ids never contain the brand (they are stored in looks)`);
    assert.ok(!ids.has(e.id), `${e.id}: duplicate id`); ids.add(e.id);
    assert.ok(Number.isInteger(e.v) && e.v >= 1, `${e.id}: v`);
    assert.ok(typeof e.name === 'string' && e.name.trim() === e.name && e.name.length >= 3 && e.name.length <= LIB.MAX_NAME, `${e.id}: name "${e.name}"`);
    assert.ok(!names.has(e.name.toLowerCase()), `${e.id}: duplicate name`); names.add(e.name.toLowerCase());
    assert.ok(LIB.CATEGORIES.includes(e.category), `${e.id}: category`);
    assert.ok(LIB.KINDS.includes(e.kind), `${e.id}: kind`);
    assert.equal(e.kind === 'camera', e.category === 'Camera Log', `${e.id}: only camera entries go in Camera Log`);
    assert.ok(typeof e.description === 'string' && e.description.length >= 30 && e.description.length <= 200, `${e.id}: description`);
    for (const s of [e.id, e.name, e.description]) assert.ok(!BANNED.test(s), `${e.id}: "${s}" uses a protected or borrowed name`);
    assert.ok(Object.isFrozen(e), `${e.id}: entries are read-only`);
    if (e.recipe) assert.ok(Object.isFrozen(e.recipe) && e.recipe.every((st) => Object.isFrozen(st) && Object.isFrozen(st[1])), `${e.id}: recipe is read-only`);
  }
  for (const e of CAMERA) {
    assert.match(e.name, / to Rec\.709$/, `${e.id}: camera names say what they convert to`);
    assert.ok(CL.curves[e.camera.curve] && CL.gamuts[e.camera.gamut], `${e.id}: known curve and gamut`);
  }
  // list(): grouped by category in CATEGORIES order; filters
  const order = SHIPPED.map((e) => LIB.CATEGORIES.indexOf(e.category));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b), 'list() is grouped by category');
  assert.deepEqual(LIB.list({ kind: 'camera' }).map((e) => e.id), CAMERA.map((e) => e.id));
  assert.ok(LIB.list({ category: 'Mono' }).length >= 3 && LIB.list({ category: 'Mono' }).every((e) => e.category === 'Mono'));
  for (const c of LIB.categories().filter((c) => c !== 'Camera Log')) assert.ok(LIB.list({ category: c }).length >= 3, `${c}: at least 3 looks`);
  // Dense Print (formerly baked into the LUT preset) is a built-in
  assert.deepEqual(LIB.ref('dense-print'), { builtin: 'dense-print', v: 1, title: 'Dense Print' });
});

test('recipes use only registered color tools and every built-in resolves exactly', { skip: skipTools }, () => {
  for (const e of SHIPPED) {
    if (e.recipe) {
      for (const [type] of e.recipe) {
        const def = LS.getTool(type);
        assert.ok(def, `${e.id}: unknown tool ${type}`);
        assert.equal(def.kind, 'color', `${e.id}: ${type} is not a color tool`);
      }
    }
    const res = LIB.resolve(LIB.ref(e.id, e.v));
    assert.ok(res && res.exact && res.entry === e, `${e.id}@${e.v} resolves exactly`);
    assert.ok(res.fns.length >= 1 && res.fns.every((f) => typeof f === 'function'));
    assert.equal(LIB.resolve(LIB.ref(e.id, e.v)).fns, res.fns, `${e.id}: compiled once per id@v`);
  }
});

test('creative LUTs: visible, finite and non-negative for any input, monotone on a grey ramp', { skip: skipTools }, () => {
  const grid = [0, 0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  const inputs = [];
  for (const r of grid) for (const g of grid) for (const b of grid) inputs.push([r, g, b].map((v) => C.toLinear(v)));
  for (const v of [1.5, 4, 16]) inputs.push([v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v], [v, v * 0.5, 0]);
  for (const e of CREATIVE) {
    const { fns } = LIB.resolve(LIB.ref(e.id));
    const run = (lin) => { const c = Float64Array.from(lin); fns.forEach((f) => f(c)); return c; };
    for (const lin of inputs) {
      const c = run(lin);
      for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(c[k]) && c[k] >= -1e-9, `${e.id}: ${c[k]} for input ${lin}`);
    }
    // a grey ramp from black to 4 stops over white never darkens
    let prev = -1;
    for (let i = 0; i <= 160; i++) {
      const x = i <= 128 ? C.toLinear(i / 128) : Math.pow(2, (i - 128) / 8);
      const y = luma(run([x, x, x]));
      assert.ok(y >= prev - 1e-6, `${e.id}: grey ramp reverses at ${x.toFixed(4)} (${prev} -> ${y})`);
      prev = y;
    }
    // visibly changes the probes
    const f = lutTool(e);
    let moved = 0;
    for (const p of PROBES) { const o = f(p); moved += Math.abs(o[0] - p[0]) + Math.abs(o[1] - p[1]) + Math.abs(o[2] - p[2]); }
    assert.ok(moved / PROBES.length / 3 > 0.01, `${e.id}: barely changes colors (${(moved / PROBES.length / 3 * 255).toFixed(2)} code values)`);
  }
});

test('creative LUTs are visibly different from the source and from each other', { skip: skipTools }, () => {
  const sc = makeScene(LS, 192, 108);
  const src = LS.image.fromInterleaved(sc.data, sc.width, sc.height, { components: 4 });
  const enc = C.encode01;
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.rgb.length; i++) s += Math.abs(enc(a.rgb[i]) - enc(b.rgb[i])); return s / a.rgb.length * 255; };
  const outs = CREATIVE.map((e) => {
    const look = LS.look.create(e.name);
    LS.look.addTool(look, 'lut', 'post', { lut: LIB.ref(e.id) });
    return LS.render(src, look, { lutSize: 33 });
  });
  CREATIVE.forEach((e, i) => assert.ok(diff(outs[i], src) > 3, `${e.id} barely changes the scene (${diff(outs[i], src).toFixed(2)} code values)`));
  const twins = [];
  for (let i = 0; i < CREATIVE.length; i++) {
    for (let j = i + 1; j < CREATIVE.length; j++) {
      const d = diff(outs[i], outs[j]);
      if (d < 2) twins.push(`${CREATIVE[i].id} ≈ ${CREATIVE[j].id} (${d.toFixed(2)} code values)`);
    }
  }
  assert.deepEqual(twins, []);
});

test('golden values: no shipped id@v changes what it renders', { skip: skipTools }, () => {
  const now = {};
  for (const e of SHIPPED) now[e.id + '@' + e.v] = fingerprint(e);
  if (process.env.CFX_PRINT_LUT_GOLDENS) {
    console.log('const GOLDEN = {\n' + Object.entries(now).map(([k, v]) => `  '${k}': ${JSON.stringify(v)}`).join(',\n') + '\n};');
  }
  assert.deepEqual(Object.keys(GOLDEN).sort(), Object.keys(now).sort(), 'every shipped id@v has golden values (and every golden id@v still ships)');
  const moved = [];
  for (const [key, rows] of Object.entries(now)) {
    rows.forEach((row, i) => row.forEach((v, k) => {
      const g = GOLDEN[key] && GOLDEN[key][i] && GOLDEN[key][i][k];
      if (!(Math.abs(v - g) <= 1e-3)) moved.push(`${key} probe ${i} ch ${k}: ${g} -> ${v}`);
    }));
  }
  assert.deepEqual(moved, [], 'a built-in changed what it renders (see the note at the top of this file)');
});

// ---------------------------------------------------------------------------
// References and resolution rules
// ---------------------------------------------------------------------------
test('ref / isRef / resolve / describe follow the documented rules', { skip: skipTools }, () => {
  const dense = LIB.get('dense-print', 1);
  assert.equal(LIB.get('dense-print'), LIB.latest('dense-print'));
  assert.equal(LIB.get('nope'), null); assert.equal(LIB.latest('nope'), null); assert.deepEqual(LIB.versions('nope'), []);
  assert.deepEqual(LIB.ref(dense), { builtin: 'dense-print', v: 1, title: 'Dense Print' });
  assert.equal(LIB.ref('nope'), null); assert.equal(LIB.ref('dense-print', 7), null);
  for (const v of [null, undefined, 0, '', 'dense-print', {}, { builtin: '' }, { builtin: 3 }, []]) assert.equal(LIB.isRef(v), false, JSON.stringify(v));
  assert.ok(LIB.isRef({ builtin: 'dense-print' }));

  // 1. exact id@v (a plain id string means "the latest, pinned")
  let r = LIB.resolve({ builtin: 'dense-print', v: 1, title: 'whatever' });
  assert.ok(r.exact && r.entry === dense);
  assert.ok(LIB.resolve('dense-print').exact);
  // 2. not available but carrying an embedded cube -> null (the lut tool renders the copy)
  assert.equal(LIB.resolve({ builtin: 'from-the-future', v: 1, b64: 'AAAA' }), null);
  assert.equal(LIB.resolve({ builtin: 'dense-print', v: 9, b64: 'AAAA' }), null);
  assert.ok(LIB.resolve({ builtin: 'dense-print', v: 1, b64: 'AAAA' }).exact, 'a known id@v ignores its embedded copy');
  // 3. newer than this build, or no usable v -> the latest, not exact
  for (const v of [9, undefined, 0, -1, 1.5, 'x', null]) {
    r = LIB.resolve({ builtin: 'dense-print', v });
    assert.ok(r && !r.exact && r.entry === LIB.latest('dense-print'), `v = ${v}`);
  }
  // 4. unknown ids and non-refs -> null
  for (const v of [{ builtin: 'nope', v: 1 }, null, undefined, 42, 'nope', {}, { b64: 'AAAA' }]) assert.equal(LIB.resolve(v), null, JSON.stringify(v));

  assert.deepEqual(LIB.describe(null), { state: 'none', entry: null, title: '' });
  assert.equal(LIB.describe({ builtin: 'dense-print', v: 1 }).state, 'builtin');
  assert.equal(LIB.describe({ builtin: 'dense-print' }).state, 'builtin');
  const newer = LIB.describe({ builtin: 'dense-print', v: 9, title: 'Dense Print' });
  assert.equal(newer.state, 'newer'); assert.equal(newer.entry, dense);
  assert.deepEqual(LIB.describe({ builtin: 'nope', v: 1, title: 'Lost' }), { state: 'missing', entry: null, title: 'Lost' });
  assert.deepEqual(LIB.describe({ builtin: 'nope', v: 1, b64: 'AAAA' }), { state: 'fallback', entry: null, title: 'nope' });
  assert.equal(LIB.describe(LS.lut.packCube(LS.lut.bakeDisplayCube([], 2, 'Mine'))).state, 'custom');
  assert.equal(LIB.describe(LS.lut.packCube(LS.lut.bakeDisplayCube([], 2, 'Mine'))).title, 'Mine');
});

test('portable / compact: look files carry a baked copy, stored looks only the reference', { skip: skipTools }, () => {
  const ref = LIB.ref('teal-dusk');
  const port = LIB.portable(ref);
  assert.deepEqual([port.builtin, port.v, port.title, port.kind, port.size], ['teal-dusk', 1, 'Teal Dusk', '3d', 33]);
  assert.equal(typeof port.b64, 'string');
  assert.equal(LIB.portable(ref, 17).size, 17);
  // this build renders the recipe; a build without teal-dusk@1 renders the copy, and the two agree
  const d = LS.getTool('lut'), ctx = LS.makeContext(100, 100);
  const exact = d.color(LS.params.normalize(d, { lut: port }), ctx);
  const copy = d.color(LS.params.normalize(d, { lut: Object.assign({}, port, { builtin: 'not-in-this-build' }) }), ctx);
  for (const p of [[0.4613, 0.4613, 0.4613], [0.87, 0.67, 0.55], [0.35, 0.55, 0.85]]) {
    const a = p.map((v) => C.toLinear(v)), b = a.slice();
    exact(a); copy(b);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(C.toDisplay(a[k]) - C.toDisplay(b[k])) < 0.01, `copy ${b} vs recipe ${a}`);
  }
  assert.deepEqual(LIB.compact(port), ref, 'compact drops the copy when this build has the id@v');
  assert.deepEqual(LIB.compact(LIB.portable({ builtin: 'teal-dusk', v: 1 })), ref, 'and fills in the title');
  // left alone: values without a reference, copies this build cannot replace, unknown ids
  const custom = LS.lut.packCube(LS.lut.bakeDisplayCube([], 2, 'Mine'));
  for (const v of [null, custom, { builtin: 'nope', v: 1 }]) { assert.equal(LIB.portable(v), v); assert.equal(LIB.compact(v), v); }
  const future = Object.assign({}, port, { v: 9 });
  assert.equal(LIB.compact(future), future, 'a newer version keeps its copy');
  assert.equal(LIB.portable(port), port, 'already portable');
  assert.ok(JSON.stringify(port).length > 50000 && JSON.stringify(LIB.compact(port)).length < 100);
});

// ---------------------------------------------------------------------------
// .cube export (for Photoshop Color Lookup, After Effects, Final Cut, PhotoCraft, Photopea)
// ---------------------------------------------------------------------------
test('every built-in bakes to a 33^3 .cube quickly and round-trips through the .cube format', { skip: skipTools }, () => {
  let total = 0;
  for (const e of SHIPPED) {
    const t0 = performance.now();
    const cube = LIB.toCube(e.id);
    const ms = performance.now() - t0;
    total += ms;
    assert.ok(ms < 400, `${e.id}: 33^3 bake took ${ms.toFixed(0)} ms`);
    assert.equal(cube.size, LIB.DEFAULT_CUBE_SIZE); assert.equal(cube.size, 33);
    assert.equal(cube.kind, '3d'); assert.equal(cube.title, e.name);
    assert.equal(cube.data.length, 33 * 33 * 33 * 3);
    for (const v of cube.data) if (!(v >= 0 && v <= 1)) assert.fail(`${e.id}: cube value ${v}`);
    // the cube agrees with the exact built-in on everyday colors
    const f = lutTool(e);
    const probes = e.kind === 'camera' ? SCENE.slice(1, 6).map((s) => grabOf(e, s)) : [[0.1, 0.1, 0.1], [0.4613, 0.4613, 0.4613], [0.8, 0.8, 0.8], [0.87, 0.67, 0.55], [0.35, 0.55, 0.85], [0.3, 0.5, 0.2]];
    for (const p of probes) {
      const exact = f(p).map(clamp01), s = LS.lut.sampleCube(cube, p[0], p[1], p[2]);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(s[k] - exact[k]) < 0.01, `${e.id}: cube ${s} vs exact ${exact} at ${p}`);
    }
  }
  assert.ok(total < 4000, `all built-ins baked in ${total.toFixed(0)} ms`);
  // text export: what other apps read
  const text = LIB.toCubeText('teal-dusk');
  const lines = text.trim().split('\n');
  assert.match(lines[0], /^# Created with ChimeraFX /);
  assert.equal(lines[1], 'TITLE "Teal Dusk"');
  assert.deepEqual(lines.slice(2, 5), ['LUT_3D_SIZE 33', 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0']);
  assert.equal(lines.length, 5 + 33 * 33 * 33);
  assert.ok(lines.slice(5).every((l) => /^\d\.\d{6} \d\.\d{6} \d\.\d{6}$/.test(l)), 'plain rows, single spaces');
  const back = LS.lut.parseCube(text), cube = LIB.toCube('teal-dusk');
  assert.equal(back.size, 33); assert.equal(back.title, 'Teal Dusk');
  let worst = 0;
  for (let i = 0; i < cube.data.length; i++) worst = Math.max(worst, Math.abs(back.data[i] - cube.data[i]));
  assert.ok(worst < 1e-6, `text round trip ${worst}`);
  // sizes, refs and entries are accepted; unknown ids give null
  assert.equal(LIB.toCube({ builtin: 'mono-red', v: 1 }, 17).size, 17);
  assert.equal(LIB.toCube(LIB.get('mono-red'), 9).size, 9);
  assert.equal(LIB.toCube('mono-red', 1).size, 2);
  assert.equal(LIB.toCube('nope'), null); assert.equal(LIB.toCubeText('nope'), null);
  // a look that uses a built-in exports the same cube (LS.lookToCube)
  const look = LS.look.create('Export');
  LS.look.addTool(look, 'lut', 'post', { lut: LIB.ref('teal-dusk') });
  const viaLook = LS.lookToCube(look, 17).cube, direct = LIB.toCube('teal-dusk', 17);
  worst = 0;
  for (let i = 0; i < direct.data.length; i++) worst = Math.max(worst, Math.abs(viaLook.data[i] - direct.data[i]));
  assert.ok(worst < 1e-6, `lookToCube vs toCube ${worst}`);
});

// ---------------------------------------------------------------------------
// Camera log curves and gamuts (LS.camlog)
// ---------------------------------------------------------------------------
const CURVE_IDS = ['slog3', 'logc3', 'logc4', 'vlog', 'clog3', 'applelog', 'bmdfilm5', 'dlog', 'flog2'];
const LEGAL = { slog3: true, vlog: true, flog2: true };
// [reflectance, published signal, tolerance] from each vendor's documents.
const PUBLISHED = {
  slog3: [[0, 95 / 1023, 0.5 / 1023], [0.18, 420 / 1023, 0.5 / 1023], [0.9, 598 / 1023, 0.5 / 1023]],     // 10-bit code 95 / 420 / 598
  logc3: [[0.18, 0.391, 5e-4]],
  logc4: [[0.18, 0.2784, 5e-4]],
  vlog: [[0, 128 / 1023, 0.5 / 1023], [0.18, 433 / 1023, 0.5 / 1023], [0.9, 602 / 1023, 0.5 / 1023]],     // 10-bit code 128 / 433 / 602
  clog3: [[0.18, 0.328, 5e-4]],                                                                            // IRE (v1)
  applelog: [[0.18, 0.4883, 5e-4]],
  bmdfilm5: [[0.18, 0.3836, 5e-4]],
  dlog: [[0.18, 0.3988, 5e-4]],
  flog2: [[0, 95 / 1023, 0.5 / 1023], [0.18, 400 / 1023, 0.5 / 1023], [0.9, 570 / 1023, 0.5 / 1023]]     // data sheet: 95 / 400 / 570
};
const LOGC4_T = (() => { const a = (2 ** 18 - 16) / 117.45, b = (1023 - 95) / 1023, c = 95 / 1023; return (2 ** (14 * (-c / b) + 6) - 64) / a; })();
const CUTS = { slog3: [0.01125], logc3: [0.010591], logc4: [LOGC4_T], vlog: [0.01], clog3: [-0.0126, 0.0126], applelog: [0.01], bmdfilm5: [0.005], dlog: [0.0078], flog2: [0.000889] };

test('camera curves: published reference points, levels and the Canon Log 3 code-value form', () => {
  assert.deepEqual(Object.keys(CL.curves).sort(), CURVE_IDS.slice().sort());
  for (const id of CURVE_IDS) {
    const cv = CL.curves[id];
    assert.equal(cv.id, id); assert.ok(cv.name);
    assert.equal(cv.legalRange, !!LEGAL[id], `${id}: levels flag`);
    for (const [x, y, tol] of PUBLISHED[id]) assert.ok(Math.abs(cv.encode(x) - y) <= tol, `${id}: ${x} -> ${cv.encode(x)} (published ${y})`);
  }
  // Canon Log 3 v1.2 is the same curve in legal code values: 18% grey at code 351 (34.3%)
  assert.ok(Math.abs((CL.curves.clog3.encode(0.18) * 876 + 64) - 351.3) < 0.5);
  // F-Log2 data sheet, IRE column: 3.5 / 38 / 58 (what a full-range frame grab holds)
  for (const [x, ire] of [[0, 3.5], [0.18, 38], [0.9, 58]]) assert.ok(Math.abs(CL.linearToGrab('flog2', x) * 100 - ire) < 0.5, `F-Log2 ${x}: ${CL.linearToGrab('flog2', x) * 100} IRE`);
  // S-Log3 / V-Log in IRE: 41% and 42% grey
  assert.ok(Math.abs(CL.linearToGrab('slog3', 0.18) - 0.4064) < 5e-4);
  assert.ok(Math.abs(CL.linearToGrab('vlog', 0.18) - 0.4212) < 5e-4);
  assert.ok(Number.isNaN(CL.grabToLinear('nope', 0.5)) && Number.isNaN(CL.linearToGrab('nope', 0.5)));
});

test('camera curves: decode inverts encode, and the pieces meet at every cut', () => {
  for (const id of CURVE_IDS) {
    const cv = CL.curves[id], tol = id === 'dlog' ? 1e-4 : 1e-9;   // D-Log's published decode constants are rounded
    let worst = 0;
    for (let i = 0; i <= 2000; i++) {
      const x = 2 ** (-12 + i * 0.008);                              // 2^-12 ... 2^4 reflectance
      worst = Math.max(worst, Math.abs(cv.decode(cv.encode(x)) - x) / x);
      const g = CL.linearToGrab(id, x);
      if (g > 0 && g < 1) worst = Math.max(worst, Math.abs(CL.grabToLinear(id, g) - x) / x);
    }
    assert.ok(worst < tol, `${id}: round trip error ${worst}`);
    for (const cut of CUTS[id]) {
      const h = 1e-9 * Math.max(1, Math.abs(cut));
      const jump = Math.abs(cv.encode(cut + h) - cv.encode(cut - h));
      assert.ok(jump < 1e-5, `${id}: encode jumps by ${jump} at ${cut}`);
      const y = cv.encode(cut), jd = Math.abs(cv.decode(y + 1e-9) - cv.decode(y - 1e-9));
      assert.ok(jd < 1e-6, `${id}: decode jumps by ${jd} at ${y}`);
    }
    // decode is monotone over the whole signal range
    let prev = -Infinity;
    for (let i = 0; i <= 1000; i++) { const x = cv.decode(i / 1000); assert.ok(x >= prev, `${id}: decode reverses at ${i / 1000}`); prev = x; }
  }
});

test('gamuts: matrices to Rec.709 keep white and match published values', () => {
  for (const id of Object.keys(CL.gamuts)) {
    const M = CL.matrixTo709(id);
    assert.equal(M.length, 9);
    const w = mulv(M, [1, 1, 1]);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(w[k] - 1) < 1e-12, `${id}: white -> ${w}`);
  }
  assert.equal(CL.matrixTo709('nope'), null);
  const I = CL.matrixTo709('rec709');
  I.forEach((v, i) => assert.ok(Math.abs(v - (i % 4 === 0 ? 1 : 0)) < 1e-12, 'Rec.709 to itself is the identity'));
  const near = (id, ref, tol) => CL.matrixTo709(id).forEach((v, i) => assert.ok(Math.abs(v - ref[i]) < tol, `${id}[${i}] = ${v}, expected ${ref[i]}`));
  // ITU-R BT.2087 (Rec.2020 -> Rec.709), published to 4 decimals
  near('rec2020', [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187], 1e-4);
  near('fgamut', [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187], 1e-4);
  near('sgamut3cine', [1.626947, -0.540139, -0.086809, -0.178516, 1.417941, -0.239425, -0.044436, -0.195920, 1.240356], 1e-4);
  near('sgamut3', [1.877915, -0.794169, -0.083746, -0.176807, 1.351000, -0.174193, -0.026201, -0.148422, 1.174623], 1e-4);
  near('awg3', [1.617523, -0.537287, -0.080237, -0.070573, 1.334613, -0.264040, -0.021102, -0.226954, 1.248056], 1e-4);
  near('awg4', [1.893123, -0.780882, -0.112242, -0.205700, 1.340257, -0.134557, -0.012706, -0.152185, 1.164891], 1e-4);
  near('vgamut', [1.806576, -0.695697, -0.110879, -0.170090, 1.305955, -0.135865, -0.025206, -0.154468, 1.179674], 1e-4);
  near('cinemagamut', [1.923861, -0.798761, -0.125101, -0.204311, 1.495899, -0.291588, -0.023685, -0.420127, 1.443812], 1e-4);
  near('dgamut', [1.674723, -0.579789, -0.094934, -0.098088, 1.333984, -0.235896, -0.040967, -0.242984, 1.283951], 1e-4);
  near('bmdwg5', [1.568424, -0.522705, -0.045719, -0.086360, 1.344948, -0.258561, -0.052042, -0.249142, 1.300917], 5e-4);
  const M = CL.matrixTo709('awg3'); M[0] = 99;
  assert.notEqual(CL.matrixTo709('awg3')[0], 99, 'callers get a copy');
});

test('camera LUTs: an 18% card lands at display 0.46, 90% white near 0.93, monotone and finite', { skip: skipFilm }, () => {
  for (const e of CAMERA) {
    const f = lutTool(e);
    const disp = (refl) => f(grabOf(e, [refl, refl, refl]));
    const g = disp(0.18), w = disp(0.9), k = disp(0);
    assert.ok(Math.abs(g[1] - 0.46) < 0.02, `${e.id}: 18% grey -> ${g}`);
    assert.ok(Math.abs(w[1] - 0.93) < 0.03, `${e.id}: 90% white -> ${w}`);
    assert.ok(k[1] < 0.02, `${e.id}: black -> ${k}`);
    for (const c of [g, w, k]) assert.ok(Math.abs(c[0] - c[1]) < 2e-3 && Math.abs(c[2] - c[1]) < 2e-3, `${e.id}: greys stay neutral ${c}`);
    let prev = -1;
    for (let i = 0; i <= 256; i++) {
      const y = luma(f([i / 256, i / 256, i / 256]));
      assert.ok(y >= prev - 1e-6, `${e.id}: grey ramp reverses at ${i / 256}`);
      prev = y;
    }
    for (const r of [0, 0.3, 0.7, 1]) for (const gg of [0, 0.3, 0.7, 1]) for (const b of [0, 0.3, 0.7, 1]) {
      const o = f([r, gg, b]);
      for (const v of o) if (!(Number.isFinite(v) && v >= 0)) assert.fail(`${e.id}: ${o} for ${[r, gg, b]}`);
    }
    // everyday colors keep their hue family
    const skin = f(grabOf(e, [0.45, 0.27, 0.19])), sky = f(grabOf(e, [0.12, 0.2, 0.42]));
    assert.ok(skin[0] > skin[1] && skin[1] > skin[2], `${e.id}: skin ${skin}`);
    assert.ok(sky[2] > sky[1] && sky[1] > sky[0], `${e.id}: sky ${sky}`);
  }
  assert.throws(() => CL.toDisplayFn('nope', 'rec709'), /unknown curve/);
  assert.throws(() => CL.toDisplayFn('slog3', 'nope'), /unknown gamut/);
});

// ---------------------------------------------------------------------------
// .cube core: Resolve-style shaper + 3D files, wide-range packing, serialization
// ---------------------------------------------------------------------------
function cubeLines(size3, f, header) {
  const lines = header.slice();
  for (let b = 0; b < size3; b++) for (let g = 0; g < size3; g++) for (let r = 0; r < size3; r++) {
    lines.push(f(r / (size3 - 1), g / (size3 - 1), b / (size3 - 1)).join(' '));
  }
  return lines;
}
const near3 = (a, b, tol, msg) => { for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - b[k]) < tol, `${msg}: ${a} vs ${b}`); };

test('parseCube: a Resolve 1D shaper + 3D cube applies the shaper first, with separate input ranges', () => {
  // identity shaper + identity cube = identity (the old parser mixed them up: (1,0,0) -> (0.33,0.33,0.33))
  let lines = ['TITLE "shaper test"', 'LUT_1D_SIZE 4', 'LUT_1D_INPUT_RANGE 0.0 1.0', 'LUT_3D_SIZE 2', 'LUT_3D_INPUT_RANGE 0.0 1.0'];
  for (let i = 0; i < 4; i++) lines.push(`${i / 3} ${i / 3} ${i / 3}`);
  lines = cubeLines(2, (r, g, b) => [r, g, b], lines);
  let cube = LS.lut.parseCube(lines.join('\n'));
  assert.equal(cube.kind, '3d'); assert.equal(cube.size, 2); assert.equal(cube.title, 'shaper test');
  assert.equal(cube.shaper.size, 4);
  near3(LS.lut.sampleCube(cube, 1, 0, 0), [1, 0, 0], 1e-6, 'identity at (1,0,0)');
  near3(LS.lut.sampleCube(cube, 0.3, 0.6, 0.9), [0.3, 0.6, 0.9], 1e-6, 'identity');
  // shaper over [0, 2] halves its input; the cube over [0, 1] doubles it -> identity over [0, 2]
  lines = ['LUT_1D_SIZE 3', 'LUT_1D_INPUT_RANGE 0.0 2.0', 'LUT_3D_SIZE 3', 'LUT_3D_INPUT_RANGE 0.0 1.0', '0 0 0', '0.5 0.5 0.5', '1 1 1'];
  lines = cubeLines(3, (r, g, b) => [2 * r, 2 * g, 2 * b], lines);
  cube = LS.lut.parseCube(lines.join('\n'));
  assert.deepEqual([cube.shaper.domainMin, cube.shaper.domainMax], [[0, 0, 0], [2, 2, 2]]);
  assert.deepEqual([cube.domainMin, cube.domainMax], [[0, 0, 0], [1, 1, 1]]);
  near3(LS.lut.sampleCube(cube, 1.5, 0.5, 1.0), [1.5, 0.5, 1.0], 1e-6, 'separate ranges');
  // a non-linear shaper (x^2 over 1024 entries) and a channel-swapping cube
  lines = ['LUT_1D_SIZE 1024', 'LUT_3D_SIZE 5'];
  for (let i = 0; i < 1024; i++) { const x = i / 1023; lines.push(`${x * x} ${x * x} ${x * x}`); }
  lines = cubeLines(5, (r, g, b) => [b, r, g], lines);
  cube = LS.lut.parseCube(lines.join('\n'));
  near3(LS.lut.sampleCube(cube, 0.2, 0.5, 0.8), [0.64, 0.04, 0.25], 1e-5, 'shaper then cube');
  // the shaper survives packing (with its own range) and serialization
  const packed = JSON.parse(JSON.stringify(LS.lut.packCube(cube)));
  assert.equal(packed.shaper.size, 1024);
  near3(LS.lut.sampleCube(LS.lut.unpackCube(packed), 0.2, 0.5, 0.8), [0.64, 0.04, 0.25], 1e-4, 'packed shaper');
  const text = LS.lut.serializeCube(cube);
  assert.match(text, /\nLUT_1D_SIZE 1024\nLUT_1D_INPUT_RANGE 0\.0 1\.0\nLUT_3D_SIZE 5\nLUT_3D_INPUT_RANGE 0\.0 1\.0\n/);
  near3(LS.lut.sampleCube(LS.lut.parseCube(text), 0.2, 0.5, 0.8), [0.64, 0.04, 0.25], 1e-5, 'serialized shaper');
  // only the 3D table present despite a LUT_1D_SIZE line: read as a plain 3D cube
  lines = cubeLines(2, (r, g, b) => [g, b, r], ['LUT_1D_SIZE 4', 'LUT_3D_SIZE 2']);
  cube = LS.lut.parseCube(lines.join('\n'));
  assert.equal(cube.shaper, undefined);
  near3(LS.lut.sampleCube(cube, 0.2, 0.5, 0.8), [0.5, 0.8, 0.2], 1e-6, '3D only');
  assert.throws(() => LS.lut.parseCube(['LUT_1D_SIZE 4', 'LUT_3D_SIZE 3', '0 0 0'].join('\n')), /expected 27 entries/);
});

test('parseCube: single-table files keep their ranges (1D and 3D)', () => {
  const one = LS.lut.parseCube(['LUT_1D_SIZE 2', 'LUT_1D_INPUT_RANGE -0.5 1.5', '0 0 0', '1 1 1'].join('\n'));
  assert.equal(one.kind, '1d');
  assert.deepEqual([one.domainMin, one.domainMax], [[-0.5, -0.5, -0.5], [1.5, 1.5, 1.5]]);
  near3(LS.lut.sampleCube(one, 0.5, 1.5, -0.5), [0.5, 1, 0], 1e-6, '1D range');
  const three = LS.lut.parseCube(cubeLines(2, (r, g, b) => [r, g, b], ['LUT_3D_SIZE 2', 'LUT_3D_INPUT_RANGE 0 2']).join('\n'));
  assert.deepEqual([three.domainMin, three.domainMax], [[0, 0, 0], [2, 2, 2]]);
  near3(LS.lut.sampleCube(three, 1, 1, 1), [0.5, 0.5, 0.5], 1e-6, '3D range');
  const dom = LS.lut.parseCube(cubeLines(2, (r, g, b) => [r, g, b], ['LUT_3D_SIZE 2', 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 2 4']).join('\n'));
  assert.deepEqual([dom.domainMin, dom.domainMax], [[0, 0, 0], [1, 2, 4]]);
  // 1D tables serialize as 1D, with their domain
  const text = LS.lut.serializeCube(one);
  assert.match(text, /\nLUT_1D_SIZE 2\nDOMAIN_MIN -0\.5 -0\.5 -0\.5\nDOMAIN_MAX 1\.5 1\.5 1\.5\n/);
  const back = LS.lut.parseCube(text);
  assert.equal(back.kind, '1d');
  near3(LS.lut.sampleCube(back, 0.5, 1.5, -0.5), [0.5, 1, 0], 1e-6, '1D round trip');
});

test('packCube: the classic format is unchanged; range packing keeps values outside [0, 1]', () => {
  const data = new Float32Array([0, 0.25, 0.5, 0.75, 1, 2.5, -0.5, NaN, 0.123456]);
  const cube = { kind: '1d', size: 3, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1], title: 'T' };
  // classic: exactly { kind, size, title, domainMin, domainMax, b64 }, uint16 of clamp01(v)
  const classic = LS.lut.packCube(cube);
  assert.deepEqual(Object.keys(classic), ['kind', 'size', 'title', 'domainMin', 'domainMax', 'b64']);
  const bytes = new Uint8Array(data.length * 2);
  data.forEach((v, i) => { const u = Math.round(Math.min(1, Math.max(0, v)) * 65535) || 0; bytes[i * 2] = u & 255; bytes[i * 2 + 1] = u >> 8; });
  assert.equal(classic.b64, LS.lut.bytesToBase64(bytes));
  const back = LS.lut.unpackCube(JSON.parse(JSON.stringify(classic)));
  assert.equal(back.data[5], 1, 'classic packing clamps 2.5 to 1');
  for (let i = 0; i < data.length; i++) {
    const u = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    assert.equal(back.data[i], Math.fround(u / 65535), 'old payloads decode exactly as before');
  }
  // range packing: 'auto' widens to the data (and always includes [0, 1])
  const wide = JSON.parse(JSON.stringify(LS.lut.packCube(cube, { range: 'auto' })));
  assert.deepEqual(wide.range, [-0.5, 2.5]);
  const wb = LS.lut.unpackCube(wide);
  [0, 0.25, 0.5, 0.75, 1, 2.5, -0.5].forEach((v, i) => assert.ok(Math.abs(wb.data[i] - v) < 1e-4, `${v} -> ${wb.data[i]}`));
  assert.ok(Math.abs(wb.data[8] - 0.123456) < 1e-4);
  const fixed = LS.lut.unpackCube(LS.lut.packCube(cube, { range: [0, 4] }));
  assert.ok(Math.abs(fixed.data[5] - 2.5) < 1e-4 && fixed.data[6] === 0, 'explicit range clamps to itself');
  // data already inside [0, 1] or an unusable range: the classic format
  assert.equal('range' in LS.lut.packCube({ kind: '1d', size: 2, data: new Float32Array([0, 0.5, 1, 1, 0.5, 0]) }, { range: 'auto' }), false);
  assert.equal('range' in LS.lut.packCube(cube, { range: [2, 1] }), false);
  // a stored range that makes no sense is ignored (read as [0, 1])
  const odd = LS.lut.unpackCube(Object.assign({}, classic, { range: ['a', 1] }));
  assert.equal(odd.data[2], back.data[2]);
});

// ---------------------------------------------------------------------------
// Registration rules (last: this test adds throwaway entries to the registry)
// ---------------------------------------------------------------------------
test('register: validates entries, is append-only, and keeps old versions rendering', () => {
  const ok = {
    id: 'zz-test-look', v: 1, name: 'Test Look', category: 'Mono', kind: 'creative',
    description: 'A throwaway entry that only the test suite registers.',
    build: () => (c) => { c[0] *= 0.5; }
  };
  const bad = (patch, re) => assert.throws(() => LIB.register(Object.assign({}, ok, patch)), re, JSON.stringify(patch));
  assert.throws(() => LIB.register(null), /expected an entry object/);
  bad({ id: 'Bad Id' }, /id must be/); bad({ id: '' }, /id must be/); bad({ id: 'a--b' }, /id must be/); bad({ id: 'x'.repeat(49) }, /id must be/);
  bad({ v: 0 }, /v must be/); bad({ v: 1.5 }, /v must be/); bad({ v: '1' }, /v must be/); bad({ v: undefined }, /v must be/);
  bad({ name: '' }, /name/); bad({ name: '   ' }, /name/); bad({ name: 'x'.repeat(LIB.MAX_NAME + 1) }, /name/);
  bad({ category: 'Nope' }, /category/); bad({ kind: 'other' }, /kind/);
  bad({ description: 'too short' }, /description/);
  bad({ recipe: [['contrast', { amount: 0.2 }]] }, /exactly one/);                       // build and recipe
  bad({ build: undefined }, /exactly one/);                                               // neither
  bad({ build: undefined, recipe: [] }, /non-empty/);
  bad({ build: undefined, recipe: [[42, {}]] }, /recipe step 0/);
  bad({ build: undefined, recipe: [['contrast', [1]]] }, /recipe step 0/);
  bad({ build: 'nope' }, /build must be/);
  bad({ kind: 'camera' }, /camera spec/);                                                 // camera kind without a camera spec
  bad({ category: 'Camera Log' }, /Camera Log/);                                          // a creative entry in Camera Log
  bad({ kind: 'camera', category: 'Camera Log', build: undefined, camera: { curve: 'nope', gamut: 'rec2020' } }, /camera needs/);
  bad({ kind: 'camera', category: 'Camera Log', build: undefined, camera: { curve: 'slog3', gamut: 'nope' } }, /camera needs/);
  bad({ id: 'dense-print' }, /already registered/);                                       // a shipped id@v never changes
  assert.equal(LIB.list().length, SHIPPED.length, 'failed registrations add nothing');

  // version alias, append-only versions, and both versions keep rendering
  const e1 = LIB.register(Object.assign({}, ok, { v: undefined, version: 1 }));
  assert.equal(e1.v, 1);
  assert.throws(() => LIB.register(ok), /already registered/);
  const e2 = LIB.register(Object.assign({}, ok, { v: 2, name: 'Test Look II', build: () => (c) => { c[0] *= 0.25; } }));
  assert.equal(LIB.latest('zz-test-look'), e2); assert.equal(LIB.get('zz-test-look', 1), e1);
  assert.deepEqual(LIB.versions('zz-test-look').map((e) => e.v), [1, 2]);
  assert.deepEqual(LIB.ref('zz-test-look'), { builtin: 'zz-test-look', v: 2, title: 'Test Look II' });
  assert.ok(LIB.list().includes(e2) && !LIB.list().includes(e1), 'list() shows the latest version only');
  const run = (value) => { const r = LIB.resolve(value); const c = [1, 1, 1]; r.fns.forEach((f) => f(c)); return [r.exact, c[0]]; };
  assert.deepEqual(run({ builtin: 'zz-test-look', v: 1 }), [true, 0.5], 'old looks keep v1');
  assert.deepEqual(run({ builtin: 'zz-test-look', v: 2 }), [true, 0.25]);
  assert.deepEqual(run({ builtin: 'zz-test-look', v: 3 }), [false, 0.25], 'a newer version falls back to the latest');
  // a recipe whose tool is not loaded never resolves (and never throws)
  LIB.register({ id: 'zz-broken', v: 1, name: 'Broken', category: 'Mono', kind: 'creative', description: 'Uses a tool that does not exist anywhere.', recipe: [['noSuchTool', {}]] });
  assert.equal(LIB.resolve(LIB.ref('zz-broken')), null);
  assert.equal(LIB.describe(LIB.ref('zz-broken')).state, 'missing');
  assert.equal(LIB.toCube('zz-broken'), null);
  // a recipe with a spatial tool never resolves either
  if (LS.getTool('grain')) {
    LIB.register({ id: 'zz-spatial', v: 1, name: 'Spatial', category: 'Mono', kind: 'creative', description: 'Uses a spatial tool, which a LUT cannot hold.', recipe: [['grain', {}]] });
    assert.equal(LIB.resolve(LIB.ref('zz-spatial')), null);
  }
});
