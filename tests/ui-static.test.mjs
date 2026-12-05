// Static + headless smoke tests for ChimeraFX Studio (ui/). No browser, no dependencies.
//
//  - ui/index.html (and the dev gallery) only reference files that exist, and nothing remote
//  - the DEV-SCRIPTS block loads ../dist/chimerafx-engine.js, then every ui/src/*.js in filename order
//  - dist/builder/ was built from the current ui/ sources (npm test builds first)
//  - the widget/scope CSS embedded in the JS matches ui/widgets.css
//  - the Chimera look (docs/UI.md "Style guide"): Archivo ships in ui/fonts with its licence, the
//    tokens, the Top zone styles, and the ChimeraFX mark drawn from UI.dom.MARK_ROWS (= scripts/icons.mjs)
//  - dist/builder/chimerafx-ui.js loads in a vm against a document stub that THROWS on any access:
//    no top-level code (and no factory) may touch the DOM until the app boots
//  - module contracts from docs/UI.md exist; icons used by the page and by every tool exist
//  - DOM-free behaviour: undo coalescing, moveTool indices, the luma histogram, and the
//    Photoshop message protocol (docs/PHOTOSHOP.md) driven through UI.host
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { stripAllowed } from './_brand.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIR = join(ROOT, 'ui');
const BUILDER = join(ROOT, 'dist', 'builder');
const DEV_BLOCK = /<!-- DEV-SCRIPTS -->([\s\S]*?)<!-- \/DEV-SCRIPTS -->/;
const BUILD_HINT = ' (run: node scripts/build.mjs)';

const read = (p) => readFileSync(p, 'utf8');
const uiSources = () => readdirSync(join(UI_DIR, 'src')).filter((f) => f.endsWith('.js')).sort();

function requireBuilt(file) {
  assert.ok(existsSync(file), relative(ROOT, file) + ' is missing' + BUILD_HINT);
  return read(file);
}

/** src/href references of an HTML file (comments removed, DEV-SCRIPTS markers kept). */
function htmlRefs(html) {
  const clean = html.replace(/<!--(?!\s*\/?DEV-SCRIPTS)[\s\S]*?-->/g, '');
  const refs = [];
  const re = /<(script|link|img|source|iframe)\b[^>]*?\s(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(clean))) refs.push({ tag: m[1].toLowerCase(), url: m[3] !== undefined ? m[3] : m[4] });
  return refs;
}

function checkRefs(htmlFile) {
  const html = read(htmlFile);
  const refs = htmlRefs(html);
  assert.ok(refs.length > 0, relative(ROOT, htmlFile) + ': no references found');
  for (const { tag, url } of refs) {
    assert.ok(!/^(https?:)?\/\//i.test(url), relative(ROOT, htmlFile) + ': remote reference ' + url + ' (no network requests allowed)');
    if (/^(data|blob|about):/i.test(url) || url.startsWith('#')) continue;
    const target = resolve(dirname(htmlFile), url.split(/[?#]/)[0]);
    assert.ok(existsSync(target), relative(ROOT, htmlFile) + ': <' + tag + '> ' + url + ' -> ' + relative(ROOT, target) + ' does not exist' +
      (url.includes('dist/') ? BUILD_HINT : ''));
  }
  return refs;
}

function checkCssUrls(cssFile) {
  const css = read(cssFile);
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|@import\s+(?:"([^"]+)"|'([^']+)')/g;
  let m;
  while ((m = re.exec(css))) {
    const url = m[1] || m[2] || m[3] || m[4] || m[5] || '';
    if (/^data:/i.test(url)) continue;
    assert.ok(!/^(https?:)?\/\//i.test(url), relative(ROOT, cssFile) + ': remote url ' + url);
    assert.ok(existsSync(resolve(dirname(cssFile), url)), relative(ROOT, cssFile) + ': url(' + url + ') does not exist');
  }
}

// ---------------------------------------------------------------------------
// vm sandbox: a window with no DOM. `document` is a Proxy that throws on access.
// ---------------------------------------------------------------------------
function makeSandbox({ search = '', uxpHost } = {}) {
  const domAccess = [];
  const listeners = { window: [], document: [] };
  const timers = new Set();
  const state = { loading: true, getElementById: null, body: null }; // body: what document.body returns once set (keyboard tests)
  const fail = (what) => { domAccess.push(what); throw new Error('DOM access before boot: ' + what); };
  const document = new Proxy({}, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined;
      if (key === 'readyState') return state.loading ? 'loading' : 'interactive';
      if (key === 'addEventListener') return (type, fn) => { listeners.document.push({ type, fn }); };
      if (key === 'getElementById' && state.getElementById) return state.getElementById;
      if (key === 'body' && state.body) return state.body;
      return fail('document.' + key);
    },
    set(t, key) { fail('document.' + String(key) + ' = …'); return false; },
    has(t, key) { fail('"' + String(key) + '" in document'); return false; }
  });
  const sb = {
    console,
    navigator: { platform: 'MacIntel', userAgent: 'node-ui-static-test' },
    location: { search, hash: '', href: 'http://127.0.0.1:4317/ui/index.html' + search, protocol: 'http:' },
    document,
    addEventListener(type, fn) { listeners.window.push({ type, fn }); },
    removeEventListener(type, fn) { listeners.window = listeners.window.filter((l) => !(l.type === type && l.fn === fn)); },
    // Timers are recorded (and unref'd) so the test can prove nothing is scheduled at load time.
    setTimeout(fn, ms) { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); if (t.unref) t.unref(); timers.add(t); return t; },
    clearTimeout(t) { timers.delete(t); clearTimeout(t); },
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64')
  };
  if (uxpHost) sb.uxpHost = uxpHost;
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  return {
    sb, domAccess, listeners, timers, state,
    run(file) { vm.runInContext(read(file), sb, { filename: relative(ROOT, file) }); },
    /** Delivers a plugin -> page message the way the WebView does (window 'message' event). */
    message(data) { listeners.window.filter((l) => l.type === 'message').forEach((l) => l.fn({ type: 'message', data })); },
    dispose() { timers.forEach((t) => clearTimeout(t)); timers.clear(); }
  };
}

function loadBuiltUI(opts) {
  const env = makeSandbox(opts);
  env.run(join(BUILDER, 'chimerafx-engine.js'));
  env.run(join(BUILDER, 'chimerafx-ui.js'));
  return env;
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Static checks
// ---------------------------------------------------------------------------
test('ui/index.html: every referenced script and stylesheet exists, nothing remote', () => {
  requireBuilt(join(ROOT, 'dist', 'chimerafx-engine.js'));
  const refs = checkRefs(join(UI_DIR, 'index.html'));
  assert.ok(refs.some((r) => r.tag === 'link' && r.url === 'styles.css'), 'index.html links styles.css');
  checkCssUrls(join(UI_DIR, 'styles.css'));
  checkCssUrls(join(UI_DIR, 'widgets.css'));
});

test('ui/dev/widgets.html: references exist', () => {
  requireBuilt(join(ROOT, 'dist', 'chimerafx-engine.js'));
  checkRefs(join(UI_DIR, 'dev', 'widgets.html'));
});

test('DEV-SCRIPTS block loads the engine, then every ui/src/*.js in filename order', () => {
  const html = read(join(UI_DIR, 'index.html'));
  const blocks = html.match(new RegExp(DEV_BLOCK.source, 'g')) || [];
  assert.equal(blocks.length, 1, 'exactly one <!-- DEV-SCRIPTS --> … <!-- /DEV-SCRIPTS --> block (scripts/build.mjs replaces it)');
  const body = DEV_BLOCK.exec(html)[1];
  const tags = [...body.matchAll(/<script\s+src="([^"]+)"\s*><\/script>/g)];
  const srcs = tags.map((m) => m[1]);
  assert.deepEqual(srcs, ['../dist/chimerafx-engine.js', ...uiSources().map((f) => 'src/' + f)]);
  const leftover = tags.reduce((s, m) => s.replace(m[0], ''), body).trim();
  assert.equal(leftover, '', 'the block contains only the script tags');
  const allScripts = html.match(/<script\b/g) || [];
  assert.equal(allScripts.length, tags.length, 'every <script> of the page is inside the DEV-SCRIPTS block (the build only bundles those)');
});

test('every element id the scripts look up exists in ui/index.html', () => {
  const html = read(join(UI_DIR, 'index.html'));
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const wanted = new Set();
  for (const f of uiSources()) {
    const src = read(join(UI_DIR, 'src', f));
    for (const m of src.matchAll(/getElementById\(\s*'([^']+)'\s*\)/g)) wanted.add(m[1]);
    for (const m of src.matchAll(/\bbind\(\s*'([^']+)'/g)) wanted.add(m[1]); // 90-app: bind(id, onClick)
  }
  // Built at runtime from a prefix (setTab / setPanel): tab-<name>, pane-<name>, btn-<side>-panel.
  for (const t of ['tools', 'controls']) { wanted.add('tab-' + t); wanted.add('pane-' + t); }
  for (const side of ['left', 'right']) wanted.add('btn-' + side + '-panel');
  for (const id of wanted) {
    if (id === 'overlay-root' || id === 'gx-widgets-css' || id === 'gx-scopes-css') continue; // created on demand
    assert.ok(ids.has(id), 'ui/index.html has no element with id="' + id + '"');
  }
});

test('dist/builder was built from the current ui/ sources', () => {
  const bundle = requireBuilt(join(BUILDER, 'chimerafx-ui.js'));
  const expected = uiSources().map((f) => {
    const p = join(UI_DIR, 'src', f);
    return `\n/* ---- ${relative(ROOT, p)} ---- */\n` + read(p);
  }).join('\n');
  assert.ok(bundle === expected, 'dist/builder/chimerafx-ui.js is stale' + BUILD_HINT);
  const html = requireBuilt(join(BUILDER, 'index.html'));
  const want = read(join(UI_DIR, 'index.html')).replace(DEV_BLOCK, '<script src="chimerafx-engine.js"></script>\n  <script src="chimerafx-ui.js"></script>');
  assert.ok(html === want, 'dist/builder/index.html is stale' + BUILD_HINT);
  assert.ok(read(join(BUILDER, 'styles.css')) === read(join(UI_DIR, 'styles.css')), 'dist/builder/styles.css is stale' + BUILD_HINT);
  const refs = checkRefs(join(BUILDER, 'index.html'));
  assert.deepEqual(refs.filter((r) => r.tag === 'script').map((r) => r.url), ['chimerafx-engine.js', 'chimerafx-ui.js']);
  assert.ok(!/src\/\d\d-|\.\.\/dist\//.test(html), 'dist/builder/index.html has no development paths');
});

test('widget + scope CSS embedded in the JS matches ui/widgets.css', () => {
  const embedded = (file) => {
    const m = /\/\*gx-css:begin\*\/`([\s\S]*?)`\/\*gx-css:end\*\//.exec(read(join(UI_DIR, 'src', file)));
    assert.ok(m, file + ': embedded CSS markers not found');
    return m[1].trim();
  };
  const css = read(join(UI_DIR, 'widgets.css'));
  const w = css.indexOf('/* ==== widgets'), s = css.indexOf('/* ==== scopes');
  assert.ok(w >= 0 && s > w, 'widgets.css has the "widgets" and "scopes" sections');
  assert.equal(css.slice(css.indexOf('\n', w) + 1, s).trim(), embedded('50-widgets.js'), 'ui/widgets.css (widgets section) differs from 50-widgets.js');
  assert.equal(css.slice(css.indexOf('\n', s) + 1).trim(), embedded('85-scopes.js'), 'ui/widgets.css (scopes section) differs from 85-scopes.js');
});

// ---------------------------------------------------------------------------
// The Chimera look (docs/UI.md, "Style guide"): Archivo, the tokens, the brand mark
// ---------------------------------------------------------------------------
test('Archivo ships with the Studio: ui/fonts holds the font and its licence, styles.css loads it, dist/builder carries both', () => {
  const woff = readFileSync(join(UI_DIR, 'fonts', 'archivo-var.woff'));
  assert.equal(woff.subarray(0, 4).toString('latin1'), 'wOFF', 'ui/fonts/archivo-var.woff is a WOFF file');
  const ofl = read(join(UI_DIR, 'fonts', 'OFL.txt'));
  assert.match(ofl, /^Copyright 2020 The Archivo Project Authors/, 'OFL.txt starts with the font\'s copyright line');
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/);
  const css = read(join(UI_DIR, 'styles.css'));
  const face = /@font-face\s*\{([^}]*)\}/.exec(css);
  assert.ok(face, 'styles.css declares the font');
  assert.match(face[1], /font-family:\s*"Archivo"/);
  assert.match(face[1], /src:\s*url\("fonts\/archivo-var\.woff"\)\s*format\("woff"\)/, 'a local file (the plugin build inlines it as data:)');
  assert.match(face[1], /font-weight:\s*100 900/);
  assert.match(face[1], /font-stretch:\s*62% 125%/, 'the width axis (the wordmark and the titles use it)');
  assert.match(css, /Archivo © 2020 The Archivo Project Authors[^*]*SIL Open Font License 1\.1, see fonts\/OFL\.txt/, 'the licence notice sits with the @font-face');
  assert.match(css, /--font:\s*"Archivo", system-ui/, 'the Studio\'s font stack starts with Archivo');
  for (const f of ['archivo-var.woff', 'OFL.txt']) {
    const built = join(BUILDER, 'fonts', f);
    assert.ok(existsSync(built), relative(ROOT, built) + ' is missing' + BUILD_HINT);
    assert.ok(readFileSync(built).equals(readFileSync(join(UI_DIR, 'fonts', f))), relative(ROOT, built) + ' is stale' + BUILD_HINT);
  }
});

test('styles: the Chimera tokens, no old accents, no :has()/color-mix(), one bannered section per part', () => {
  const css = read(join(UI_DIR, 'styles.css')), wcss = read(join(UI_DIR, 'widgets.css'));
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)[1];
  const token = (name) => { const m = new RegExp('--' + name + ':\\s*([^;]+);').exec(root); return m && m[1].trim(); };
  const palette = { graphite: '#1b1e21', header: '#1d2024', well: '#15181a', edge: '#30353a', 'edge-soft': '#292d32', silver: '#dadde0',
    pewter: '#8f969d', lead: '#636a71', orange: '#ff964f', amber: '#e2b062', brick: '#e36b67', 'st-top': '#e58fb5' };
  for (const [k, v] of Object.entries(palette)) assert.equal(token(k), v, '--' + k);
  for (const [k, v] of Object.entries({ bg: 'graphite', text: 'silver', muted: 'pewter', faint: 'lead', accent: 'orange', danger: 'brick', warn: 'amber' })) {
    assert.equal(token(k), 'var(--' + v + ')', '--' + k + ' (the Studio name) follows the palette');
  }
  for (const st of ['subject', 'matte', 'lens', 'camera', 'post', 'top']) assert.ok(token('st-' + st), '--st-' + st + ' (stage hue)');
  const wroot = /:root\s*\{([\s\S]*?)\n\}/.exec(wcss)[1];
  assert.match(wroot, /--gx-accent:\s*#ff964f;/, 'the widgets use the same accent');
  assert.match(wroot, /--gx-field:\s*#15181a;/);
  for (const [name, withComments] of [['ui/styles.css', css], ['ui/widgets.css', wcss]]) {
    const text = withComments.replace(/\/\*[\s\S]*?\*\//g, '');
    // The pre-Chimera oranges, teal, reds, yellow and green, and ChimeraLink's ice (ChimeraFX's accent before 0.2.7).
    const old = /#ff7a1a|#ff9a4d|#ffb067|#f06d10|255,\s*122,\s*26|53,\s*194,\s*193|#ff5a52|#ff5c5c|#ff8079|255,\s*90,\s*82|#ffc14d|#4fd18b|#93d4ee|#8ecde6|147,\s*212,\s*238|--ice\b/i.exec(text);
    assert.ok(!old, name + ' still uses the old accent ' + (old && old[0]) + ' (use the tokens: orange, amber, brick)');
    assert.ok(!/:has\(|color-mix\(/.test(text), name + ': no :has() or color-mix() (Safari 16 / WKWebView)');
  }
  const banners = [...css.matchAll(/^\/\* ===== (.+?) ===== \*\/$/gm)].map((m) => m[1]);
  for (const b of ['Font', 'Tokens', 'Base', 'Buttons', 'Toolbar', 'Brand', 'Side panels', 'My Looks (left panel)', 'Viewer', 'Controls (Controls tab)',
    'Chain', 'Chain: Top zone', 'Chain: chips', 'Menus', 'Modals', 'Responsive']) assert.ok(banners.includes(b), 'styles.css has a "' + b + '" section banner');
  assert.equal(new Set(banners).size, banners.length, 'section banners are unique');
});

test('styles: the Top zone has its hue, a hairline divider and one column beside the rows, its well opaque', () => {
  const css = read(join(UI_DIR, 'styles.css'));
  const rule = (sel) => {
    const m = new RegExp('(?:^|\\n|,\\s*)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'styles.css has a rule for ' + sel);
    return m[1];
  };
  const top = rule('.zone[data-stage="top"]');
  assert.match(top, /--st:\s*var\(--st-top\)/);
  assert.match(rule('.zone-sep'), /width:\s*1px/);
  // One column at the right end of the footer, outside the scrolling table (70-chain puts it
  // there), beside every row: no sticky tricks, its well (.zone-list) tinted over --well.
  const any = rule('.zone-any');
  assert.doesNotMatch(any, /position:\s*sticky/);
  assert.match(any, /max-width:\s*34%/);
  assert.match(rule('.zone-any .zone-list'), /background:[^;]*rgba\(var\(--st-top-rgb\)[^;]*var\(--well\)\s*;/, 'its rose tint sits on the well: opaque');
  assert.match(rule('.stage-dot.stage-top'), /var\(--st-top\)/);
  // The drop tints sit on the well too: cells stay opaque under the sticky heads.
  assert.match(rule('.chain.is-dragging .zone.is-drop-target'), /background:[^;]*var\(--well\)/);
  assert.match(rule('.chain.is-dragging .zone-any.is-drop-target .zone-list'), /background:[^;]*var\(--well\)/);
  // The sticky heads and pass column are opaque (the rows scroll under them).
  for (const sel of ['.chain-headband', '.chain-passes', '.pass-head']) assert.match(rule(sel), /background:\s*var\(--header\)/, sel + ' is opaque');
});

test('styles: the Controls header cuts nothing short: the stage and group line runs under the actions, a long name wraps', () => {
  // In a 308-330 px panel the name and the stage + group line got only the width left of the four
  // action buttons (122-146 px): the group read "C…" or "Light…" for most tools at 1100 px and
  // "Chromatic Aberration" lost its end. Measured in the browser at 1100, 1440 and 1920 px.
  const css = read(join(UI_DIR, 'styles.css'));
  const rule = (sel) => {
    const m = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'styles.css has a rule for ' + sel);
    return m[1];
  };
  const row = rule('.ctl-title-row');
  assert.match(row, /display:\s*grid/);
  assert.match(row, /grid-template-columns:\s*36px minmax\(0, 1fr\) auto/, 'icon · name · actions');
  assert.match(rule('.ctl-titles'), /display:\s*contents/, 'the name and the sub line are cells of that grid');
  assert.match(rule('.ctl-icon'), /grid-row:\s*1 \/ span 2/);
  assert.match(rule('.ctl-actions'), /grid-column:\s*3;[^}]*grid-row:\s*1/);
  assert.match(rule('.ctl-sub'), /grid-column:\s*2 \/ 4/, 'the stage and group line spans the actions column too');
  const name = rule('.ctl-name');
  assert.ok(!/white-space:\s*nowrap/.test(name) && !/text-overflow:\s*ellipsis/.test(name), 'the name is not cut to one line');
  assert.match(name, /-webkit-line-clamp:\s*2/, 'a long name takes two lines at most');
});

test('styles: nothing slides into place while the Studio boots (My Looks folding in a narrow window, the pass column\'s first width)', () => {
  // Every open in a window under 1280 px slid My Looks shut, and a restored or re-edited stack
  // slid the pass column from its default width with the names squeezed to a letter. The page
  // starts with .app.is-booting (ui/index.html) and 90-app removes it once the image is in.
  const css = read(join(UI_DIR, 'styles.css'));
  const rule = (sel) => {
    const m = new RegExp('(?:^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css);
    assert.ok(m, 'styles.css has a rule for ' + sel);
    return m[1];
  };
  assert.match(rule('.workspace'), /transition:\s*grid-template-columns/, 'the panels slide after boot');
  assert.match(rule('.app.is-booting .workspace'), /transition:\s*none/);
  // The pass column has one width for a single pass and a stack alike (the chain's table), and
  // never slides: only its shade fades in.
  assert.doesNotMatch(rule('.chain-passes'), /transition:[^;]*(flex-basis|width)/, 'the pass column never slides');
  assert.match(read(join(UI_DIR, 'index.html')), /<div id="app" class="app is-booting">/);
  const app = read(join(UI_DIR, 'src', '90-app.js'));
  // A transition starts with the style computed after a change. In browser mode the whole boot
  // (the fold, the restored look, the end of .is-booting) runs in one task, so removing the class
  // in the same style update as the fold slid My Looks shut anyway on a first launch (no session
  // saved) in a narrow window. endBoot computes the layout boot set before the class goes.
  const fnBody = (name) => {
    const m = new RegExp('\\n  function ' + name + '\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n').exec(app);
    assert.ok(m, '90-app.js has ' + name + '()');
    return m[1];
  };
  const calls = [];
  const fakeApp = { get offsetWidth() { calls.push('layout'); return 1100; }, classList: { remove: (c) => calls.push('remove ' + c) } };
  new Function('app', fnBody('endBoot'))(fakeApp);
  assert.deepEqual(calls, ['layout', 'remove is-booting'], 'the layout is computed while .is-booting still holds, then the class goes');
  assert.equal((app.match(/classList\.remove\('is-booting'\)/g) || []).length, 1, 'only endBoot ends the boot');
  assert.match(fnBody('onInit'), /\n    endBoot\(\);$/, 'boot ends with endBoot on success');
  assert.match(fnBody('onInitError'), /\n    endBoot\(\);$/, 'and on failure');
});

test('the brand: the ChimeraFX mark comes from UI.dom.MARK_ROWS (the same rows as scripts/icons.mjs) and is filled at boot', async () => {
  const { MARK_ROWS } = await import('../scripts/icons.mjs');
  const env = loadBuiltUI();
  try {
    const D = env.sb.ChimeraFXUI.dom;
    const rows = Array.from(D.MARK_ROWS);
    assert.deepEqual(rows, Array.from(MARK_ROWS), 'ui/src/00-dom.js and scripts/icons.mjs draw the same mark');
    assert.ok(Object.isFrozen(D.MARK_ROWS));
    assert.equal(rows.length, 14);
    rows.forEach((r, y) => { assert.equal(r.length, 18, 'row ' + y); assert.match(r, /^[.#o]+$/, 'row ' + y); });
    assert.deepEqual(rows.slice(8, 10).map((r) => r.slice(8, 10)), ['oo', 'oo'], 'the node: 2 x 2 orange dots, between the triangles');
    assert.equal(rows.join('').replace(/[^o]/g, '').length, 4);
    const svg = D.markSvg();
    assert.match(svg, /^<svg [^>]*viewBox="0 0 18 14"[^>]*width="36" height="28"/, '2 px a block by default');
    assert.equal((svg.match(/<circle /g) || []).length, rows.join('').replace(/\./g, '').length, 'one dot per block of the mark');
    assert.match(svg, /<g fill="url\(#cfx-lit\)">/);
    assert.match(svg, /<g fill="#fc8c45">/, 'the node is lit orange');
    assert.equal((svg.match(/<g fill=/g) || []).length, 2, 'two paints: the triangles\' light and the node');
    assert.equal((svg.match(/filter="url\(#cfx-glow\)"/g) || []).length, 4, 'each node dot glows');
    const dim = D.markSvg({ dim: true, width: 72, height: 56, className: 'empty-mark' });
    assert.ok(!/cfx-lit|cfx-glow/.test(dim), 'the dim mark needs no paints');
    assert.match(dim, /class="empty-mark"[^>]*width="72" height="56"/);
    assert.deepEqual(env.domAccess, [], 'markSvg builds a string: no DOM');
    // The Photopea bookmark page (it runs no Studio script) holds the same mark inline, with its paints.
    const bookmark = read(join(ROOT, 'photopea', 'bookmark.html'));
    assert.ok(bookmark.includes(D.markSvg({ className: 'mark', width: 54, height: 42 })),
      'photopea/bookmark.html holds the mark as markSvg({ className: \'mark\', width: 54, height: 42 }) writes it');
    assert.match(bookmark, /<svg class="sprite"[^>]*>\s*<defs><linearGradient id="cfx-lit"[\s\S]*?<filter id="cfx-glow"/);
  } finally { env.dispose(); }
  const html = read(join(UI_DIR, 'index.html'));
  const sprite = /<svg class="sprite"[^>]*>[\s\S]*?<\/svg>/.exec(html);
  assert.ok(sprite, 'ui/index.html holds the mark\'s paints in an <svg class="sprite">');
  assert.match(sprite[0], /<linearGradient id="cfx-lit"/);
  assert.match(sprite[0], /<filter id="cfx-glow"/);
  assert.match(read(join(UI_DIR, 'styles.css')), /\.sprite\s*\{[^}]*width:\s*0;[^}]*height:\s*0;[^}]*overflow:\s*hidden/, 'rendered but invisible (display:none would stop the paints)');
  assert.match(html, /<span class="brand-mark" id="brand-mark" aria-hidden="true"><\/span>/, 'the mark is filled at boot, no icon placeholder');
  assert.match(html, /<span class="brand-ver" id="brand-ver"><\/span>/);
  assert.match(read(join(UI_DIR, 'src', '90-app.js')), /getElementById\('brand-mark'\)[\s\S]{0,200}D\.markSvg\(/, '90-app fills the mark at boot');
});

test('UI.dom.slug: file-name safe, at most 200 bytes of UTF-8 cut between characters, no control characters, no dots or spaces at the end', () => {
  const env = loadBuiltUI();
  try {
    const D = env.sb.ChimeraFXUI.dom;
    const bytes = (s) => Buffer.byteLength(s, 'utf8');
    // As before: the characters file systems refuse go, white space is one space, a fallback for nothing.
    assert.equal(D.slug('  Teal / Orange: "Night"?  '), 'Teal Orange Night');
    assert.equal(D.slug('Golden  Hour\t\tWarmth'), 'Golden Hour Warmth');
    assert.equal(D.slug('', 'look'), 'look');
    assert.equal(D.slug(null), 'untitled');
    assert.equal(D.slug('<>|*?', 'look'), 'look');
    // Control characters (U+0000-U+001F, U+007F) never reach a file name: each run is a space.
    const ctl = D.slug('Warm\u0000Look\u0007\u001b[31m\u007f v2\nend');
    assert.ok(!/[\u0000-\u001f\u007f]/.test(ctl), JSON.stringify(ctl));
    assert.equal(ctl, 'Warm Look [31m v2 end');
    // No dots or spaces at the end (Windows drops them); only dots falls back.
    assert.equal(D.slug('Look...'), 'Look');
    assert.equal(D.slug('Look . .\u0001'), 'Look');
    assert.equal(D.slug('...', 'look'), 'look');
    assert.equal(D.slug('.hidden v1.2'), '.hidden v1.2', 'dots elsewhere stay');
    // 120 characters of a 3-byte script (360 bytes): 66 characters, 198 bytes.
    const cjk = '夜'.repeat(120);
    assert.equal(bytes(cjk), 360);
    assert.equal(D.slug(cjk), '夜'.repeat(66));
    // Characters outside the BMP (4 bytes, a surrogate pair) are never cut in half.
    assert.equal(D.slug('\u{1F3AC}'.repeat(60)), '\u{1F3AC}'.repeat(50), '200 bytes exactly');
    assert.equal(D.slug('a' + '\u{1F3AC}'.repeat(60)), 'a' + '\u{1F3AC}'.repeat(49), 'the next one would make 201 bytes');
    assert.equal(D.slug('é'.repeat(150)), 'é'.repeat(100));
    assert.equal(D.slug('x'.repeat(300)), 'x'.repeat(200));
    // A cut that leaves a space or a dot at the end drops it too.
    assert.equal(D.slug('x'.repeat(199) + ' tail'), 'x'.repeat(199));
    assert.equal(D.slug('x'.repeat(198) + '. tail'), 'x'.repeat(198));
    // Half a surrogate pair is not text: dropped, before white space is joined and trimmed.
    assert.equal(D.slug('a\ud800b\udc00c\ud83c'), 'abc');
    assert.equal(D.slug('\udc00 Look'), 'Look', 'no space at the start');
    assert.equal(D.slug(' \ud800 Look \udfac '), 'Look');
    assert.equal(D.slug('Warm \ud800 Look'), 'Warm Look', 'one space');
    // The longest look name in any script, plus the longest extension the Studio adds, fits in 255 bytes.
    for (const ch of ['x', 'é', '夜', '\u{1F3AC}']) {
      for (const ext of ['_65.cube', '.cfxlook', '.tiff']) assert.ok(bytes(D.slug(ch.repeat(120), 'look') + ext) <= 255, ch + ext);
    }
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('no trademarked names or the old project names in the UI', () => {
  // GFXr may only remain as a frozen identifier or a legacy form that is still read
  // (tests/_brand.mjs lists each one); those are removed before the check.
  const banned = /\bMBL26\b|\bGFXr\b|magic\s*bullet|red\s*giant|\bmaxon\b|looks\s*builder|photolooks|colorista|\bpro-?mist\b|\bkodak\b|\bfuji(film)?\b|\bportra\b|\bvelvia\b|\bektachrome\b|\btechnicolor\b/i;
  const files = [];
  (function walk(dir) {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|css|html|md)$/.test(f)) files.push(p);
    }
  })(UI_DIR);
  for (const f of files) {
    const rel = relative(ROOT, f);
    const text = read(f).split('\n').map((line) => stripAllowed(rel, line)).join('\n');
    const m = banned.exec(text);
    assert.ok(!m, rel + ':' + (m && text.slice(0, m.index).split('\n').length) + ' mentions "' + (m && m[0]) + '"');
  }
});

test('the preset library is gone from the Studio and the plugin', () => {
  const files = uiSources().map((f) => join(UI_DIR, 'src', f))
    .concat(['main.js', 'lib/psio.js', 'lib/store.js', 'lib/studio.js', 'index.html'].map((f) => join(ROOT, 'photoshop', f)));
  for (const f of files) {
    const m = /\b(listPresets|instantiatePreset|presetCategories|registerPresets|presetId)\b/.exec(read(f));
    assert.ok(!m, relative(ROOT, f) + ' still uses ' + (m && m[0]));
  }
  assert.ok(!existsSync(join(ROOT, 'engine/src/presets')), 'engine/src/presets is not part of the engine any more');
  const html = read(join(UI_DIR, 'index.html'));
  assert.match(html, /<aside[^>]*id="panel-left"[^>]*aria-label="My Looks"/);
  assert.match(html, /<span class="panel-title">My Looks<\/span>/);
  assert.match(html, /<span class="brand-name">Chimera<span class="brand-fx">FX<\/span><\/span>/);
});

// ---------------------------------------------------------------------------
// Load-time behaviour
// ---------------------------------------------------------------------------
test('dist/builder/chimerafx-ui.js loads without touching the DOM (browser mode)', () => {
  requireBuilt(join(BUILDER, 'chimerafx-ui.js'));
  const env = loadBuiltUI();
  try {
    assert.deepEqual(env.domAccess, [], 'top-level code touched the DOM');
    assert.equal(env.timers.size, 0, 'no timers may be scheduled while the scripts load');
    const UI = env.sb.ChimeraFXUI;
    assert.ok(UI && env.sb.ChimeraFX, 'ChimeraFXUI and ChimeraFX globals exist');
    assert.equal(UI.host.kind, 'browser');
    assert.deepEqual(env.listeners.window.map((l) => l.type), [], 'browser mode adds no window listeners at load');
    // 90-app defers boot to DOMContentLoaded; booting without #app must bail out quietly.
    const ready = env.listeners.document.filter((l) => l.type === 'DOMContentLoaded');
    assert.equal(ready.length, 1, 'boot waits for DOMContentLoaded');
    env.state.loading = false;
    env.state.getElementById = () => null;
    ready[0].fn();
    assert.deepEqual(env.domAccess, [], 'boot() without #app returns before touching anything else');
  } finally { env.dispose(); }
});

test('dist/builder/chimerafx-ui.js loads without touching the DOM (Photoshop mode)', () => {
  const env = loadBuiltUI({ uxpHost: { postMessage() {} } });
  try {
    assert.deepEqual(env.domAccess, []);
    assert.equal(env.timers.size, 0);
    assert.equal(env.sb.ChimeraFXUI.host.kind, 'photoshop');
    assert.deepEqual(env.listeners.window.map((l) => l.type), ['message'], 'listens for plugin messages from the start');
  } finally { env.dispose(); }
  const env2 = loadBuiltUI({ search: '?host=photoshop' });
  try {
    assert.equal(env2.sb.ChimeraFXUI.host.kind, 'photoshop', '?host=photoshop selects the Photoshop code path');
    assert.deepEqual(env2.domAccess, []);
  } finally { env2.dispose(); }
});

test('module contracts from docs/UI.md are present', () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI;
    const fns = (obj, names, label) => names.forEach((n) => assert.equal(typeof obj[n], 'function', label + '.' + n + ' is a function'));
    fns(UI.dom, ['h', '$', '$$', 'on', 'debounce', 'rafThrottle', 'clamp', 'icon', 'toolIcon', 'menu', 'toast', 'modal', 'prompt', 'confirm', 'segmented'], 'UI.dom');
    fns(UI.widgets, ['slider', 'toggle', 'choice', 'colorSwatch', 'colorWheel', 'curveEditor', 'pointField', 'lutField', 'textField'], 'UI.widgets');
    fns(UI.scopes, ['create', 'histogram'], 'UI.scopes');
    fns(UI.host, ['init', 'apply', 'cancel', 'openFile', 'saveFile', 'onStatus', 'detect'], 'UI.host');
    fns(UI.host.storage, ['get', 'set'], 'UI.host.storage');
    fns(UI.state, ['on', 'off', 'emit', 'init', 'setLook', 'select', 'addTool', 'removeTool', 'moveTool', 'duplicateTool',
      'toggleTool', 'resetTool', 'setParam', 'setParams', 'setStrength', 'undo', 'redo', 'installKeyboard',
      // look format v2: passes (bottom -> top) and the Top group
      'pass', 'getPass', 'passOfTool', 'stageTools', 'indexInStage', 'selectPass', 'addPass', 'addLookAsPass', 'removePass',
      'duplicatePass', 'movePass', 'setPass', 'togglePass'], 'UI.state');
    fns(UI.renderer, ['setImage', 'request', 'renderThumb', 'displayed', 'exportFull', 'sessionFor', 'renderOptions', 'renderBefore'], 'UI.renderer');
    for (const m of ['viewer', 'controls', 'chain', 'library', 'presets']) fns(UI[m], ['init'], 'UI.' + m);
    assert.deepEqual([...UI.scopes.MODES], ['waveform', 'parade', 'vectorscope', 'histogram']);
    assert.equal(typeof UI.app, 'object');
    // FROZEN since 0.1.0: the user's saved looks, settings and session live under these keys.
    assert.deepEqual(JSON.parse(JSON.stringify(UI.host.KEYS)), { userLooks: 'gfxr.userLooks', settings: 'gfxr.settings', session: 'gfxr.session' });
    assert.ok(Object.isFrozen(UI.host.KEYS));
  } finally { env.dispose(); }
});

test('icons used by the page, the UI contract and every registered tool exist', () => {
  const env = loadBuiltUI();
  try {
    const D = env.sb.ChimeraFXUI.dom, LS = env.sb.ChimeraFX;
    const html = read(join(UI_DIR, 'index.html'));
    const pageIcons = [...html.matchAll(/data-icon="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(pageIcons.length > 5);
    const contract = ('undo redo eye eyeOff close plus search folder save download upload settings scopes split before after fit zoom ' +
      'chevronDown chevronRight drag reset trash duplicate menu check warn info subject matte lens camera post').split(' ');
    const toolKeys = ('sun contrast levels curve rolloff fade spot saturation temperature wheels hue split tint filter duotone bw film ' +
      'print bleach lut grain diffusion glow fog gradient star streak vignette edge tilt distortion aberration clarity skin sharpen letterbox').split(' ');
    for (const k of pageIcons.concat(contract, LS.STAGES.map((s) => s.id))) assert.ok(D.hasIcon(k), 'icon "' + k + '" exists');
    for (const k of toolKeys) assert.ok(D.hasIcon(D.toolIconKey(k)), 'tool icon "' + k + '" exists');
    for (const def of LS.listTools()) {
      if (def.icon) assert.ok(D.hasIcon(D.toolIconKey(def.icon)), def.type + ': icon "' + def.icon + '" exists');
    }
    assert.equal(D.toolIconKey('split'), 'splitTone', 'tool key "split" means split toning, not the split view');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

// ---------------------------------------------------------------------------
// Headless behaviour (no DOM involved)
// ---------------------------------------------------------------------------
test('state: slider gestures coalesce into one undo step; moveTool indices', () => {
  const env = loadBuiltUI();
  try {
    const S = env.sb.ChimeraFXUI.state, LS = env.sb.ChimeraFX;
    S.init(null);
    const def = LS.listTools().find((d) => d.params.some((p) => p.type === 'number' && p.max > p.min));
    const spec = def.params.find((p) => p.type === 'number' && p.max > p.min);
    const tool = S.addTool(def.type);
    assert.equal(S.selectedId, tool.id, 'a new tool is selected');
    const d0 = tool.params[spec.key];
    const v = (f) => spec.min + (spec.max - spec.min) * f;
    S.setParam(tool.id, spec.key, v(0.6), { final: false });
    S.setParam(tool.id, spec.key, v(0.7), { final: false });
    S.setParam(tool.id, spec.key, v(0.8), { final: true });
    assert.ok(Math.abs(S.getTool(tool.id).params[spec.key] - v(0.8)) < 1e-9);
    assert.equal(S.undo(), true);
    assert.equal(S.getTool(tool.id).params[spec.key], d0, 'one undo reverts the whole drag');
    assert.equal(S.undo(), true);
    assert.equal(S.look.passes[0].tools.length, 0, 'the next undo removes the tool');
    assert.equal(S.undo(), false);
    S.redo(); S.redo();
    assert.ok(Math.abs(S.getTool(tool.id).params[spec.key] - v(0.8)) < 1e-9, 'redo replays both steps');

    // moveTool: `index` is the position among the stage's OTHER tools (what the chain's drop slot computes).
    S.init(null);
    const post = LS.toolsForStage('post').slice(0, 3);
    assert.equal(post.length, 3, 'three tools allowed in Post');
    const [a, b, c] = post.map((d) => S.addTool(d.type, 'post'));
    const order = () => Array.from(S.stageTools('post'), (t) => t.id); // copy out of the vm realm
    assert.deepEqual(order(), [a.id, b.id, c.id]);
    assert.equal(S.moveTool(a.id, 'post', 2), true);
    assert.deepEqual(order(), [b.id, c.id, a.id]);
    assert.equal(S.moveTool(a.id, 'post', 2), false, 'dropping a tool where it already is is a no-op');
    assert.equal(S.moveTool(a.id, 'post', 0), true);
    assert.deepEqual(order(), [a.id, b.id, c.id]);
    assert.equal(S.undo(), true);
    assert.deepEqual(order(), [b.id, c.id, a.id], 'moves are undoable');
  } finally { env.dispose(); }
});

test('state: a step that sets several params is named with their labels, like a one-param step (the Undo / Redo tooltips)', () => {
  const env = loadBuiltUI();
  try {
    const S = env.sb.ChimeraFXUI.state, LS = env.sb.ChimeraFX;
    S.init(null);
    const labelOf = (type, key) => LS.getTool(type).params.find((p) => p.key === key).label;
    // The LUT browser, Load .cube… and Clear set the LUT and the chip name together.
    const lut = S.addTool('lut', 'post');
    S.setParams(lut.id, { lut: LS.lutLibrary.ref(LS.lutLibrary.list()[0].id), name: 'Graded' }, { final: true });
    assert.equal(S.historyInfo().undoLabel, 'LUT: ' + labelOf('lut', 'lut') + ', ' + labelOf('lut', 'name'));
    assert.equal(S.historyInfo().undoLabel, 'LUT: LUT File, Name');
    // An eyedropper pick of a colour (setParams) and the swatch's popover (setParam) name the same step.
    const duo = S.addTool('duotone', 'post');
    S.setParams(duo.id, { midColor: '#336699' }, { final: true });
    const picked = S.historyInfo().undoLabel;
    S.setParam(duo.id, 'midColor', '#996633', { final: true });
    assert.equal(picked, S.historyInfo().undoLabel);
    assert.equal(picked, 'Duotone: ' + labelOf('duotone', 'midColor'));
  } finally { env.dispose(); }
});

// Look format v2 in the Studio state: passes (bottom -> top), the active pass, the Top group.
function passEnv() {
  const env = loadBuiltUI();
  const S = env.sb.ChimeraFXUI.state, LS = env.sb.ChimeraFX;
  const log = [];
  S.on('look', (e) => log.push(Object.assign({ ev: 'look' }, JSON.parse(JSON.stringify(e)))));
  S.on('pass', (e) => log.push({ ev: 'pass', id: e.id }));
  S.on('select', (e) => log.push({ ev: 'select', id: e.id }));
  const snap = () => JSON.stringify({ look: S.look, active: S.activePassId, sel: S.selectedId });
  const ids = () => Array.from(S.look.passes, (p) => p.id);
  // Every new undo step (and every undo / redo) emits 'history'; merged edits don't.
  let historyEvents = 0;
  S.on('history', () => { historyEvents++; });
  const steps = () => historyEvents;
  /** Runs `fn` and checks it made exactly one undo step: undo restores everything (incl. the active pass), redo replays it. */
  function oneStep(label, fn) {
    const before = snap(), h0 = historyEvents;
    const out = fn();
    const after = snap();
    assert.notEqual(after, before, label + ' changes the look');
    assert.equal(historyEvents - h0, 1, label + ' adds exactly one undo step');
    assert.equal(S.undo(), true);
    assert.equal(snap(), before, label + ': one undo restores the look, the active pass and the selection');
    assert.equal(S.redo(), true);
    assert.equal(snap(), after, label + ': redo replays it');
    return out;
  }
  return { env, S, LS, log, snap, ids, steps, oneStep };
}

test('state: every pass command is one undo step; pass opacity drags coalesce; undo restores the active pass', () => {
  const { env, S, LS, log, ids, steps, oneStep } = passEnv();
  try {
    S.init(null);
    const base = S.pass().id;
    assert.equal(S.activePassId, base, 'a new look starts on its only pass');
    assert.equal(S.canUndo(), false);

    // '+': an empty 'Pass 2' at 50% Normal reading the passes below it, above the active pass, made active.
    const p2 = oneStep('addPass()', () => S.addPass()).id;
    let p = S.getPass(p2);
    assert.deepEqual([p.name, p.opacity, p.blend, p.source, p.tools.length], ['Pass 2', 0.5, 'normal', 'previous', 0]);
    assert.deepEqual(ids(), [base, p2]);
    assert.equal(S.activePassId, p2, 'the new pass is active');
    assert.ok(log.some((e) => e.ev === 'look' && e.kind === 'structure' && e.op === 'addPass' && e.passId === p2));
    assert.deepEqual(log.filter((e) => e.ev === 'pass').map((e) => e.id).slice(-1), [p2], "'pass' tells which pass became active");

    // selectPass: no undo step, a 'pass' event; unknown ids are refused.
    log.length = 0;
    const depth = steps();
    assert.equal(S.selectPass(base), true);
    assert.equal(S.activePassId, base);
    assert.equal(steps(), depth, 'selecting a pass is not an edit');
    assert.deepEqual(log, [{ ev: 'pass', id: base }]);
    assert.equal(S.selectPass('p_nope'), false);
    assert.equal(S.activePassId, base);

    // With props and from the base: inserted directly above the active pass; undo goes back to the base.
    const p3 = oneStep('addPass(props)', () => S.addPass({ name: 'Grain', opacity: 0.3, blend: 'softLight', source: 'original' })).id;
    p = S.getPass(p3);
    assert.deepEqual([p.name, p.opacity, p.blend, p.source], ['Grain', 0.3, 'softLight', 'original']);
    assert.deepEqual(ids(), [base, p3, p2]);
    assert.equal(S.activePassId, p3);
    S.undo();
    assert.equal(S.activePassId, base, 'undo returns to the pass that was active');
    S.redo();
    assert.equal(S.activePassId, p3, 'redo returns to the new pass');

    // An opacity drag: non-final edits and the final one make ONE undo step.
    log.length = 0;
    oneStep('opacity drag', () => {
      S.setPass(p3, { opacity: 0.4 }, { final: false });
      S.setPass(p3, { opacity: 0.55 }, { final: false });
      S.setPass(p3, { opacity: 0.7 }, { final: true });
    });
    assert.equal(S.getPass(p3).opacity, 0.7);
    const passEvents = log.filter((e) => e.ev === 'look' && e.kind === 'pass');
    assert.deepEqual(passEvents.slice(0, 3).map((e) => [e.passId, e.key, e.final]), [[p3, 'opacity', false], [p3, 'opacity', false], [p3, 'opacity', true]]);

    oneStep('blend', () => S.setPass(p3, { blend: 'screen' }, { final: true }));
    oneStep('source', () => S.setPass(p3, { source: 'previous' }, { final: true }));
    oneStep('rename', () => S.setPass(p3, { name: '  Grain wash ' }, { final: true }));
    assert.equal(S.getPass(p3).name, 'Grain wash');
    // Invalid or unchanged values: no undo step (the event still reports the final flag).
    const d1 = steps();
    assert.equal(S.setPass(p3, { blend: 'dissolve' }, { final: true }), false);
    assert.equal(S.setPass(p3, { opacity: 0.7 }, { final: true }), false);
    assert.equal(S.setPass(p3, { tools: [] }), false, 'only pass settings can be patched');
    assert.equal(S.getPass(p3).blend, 'screen');
    assert.equal(steps(), d1);

    oneStep('togglePass', () => S.togglePass(p3));
    assert.equal(S.getPass(p3).enabled, false);
    assert.equal(S.togglePass(p3, false), false, 'already hidden');

    oneStep('movePass', () => S.movePass(p3, 0));
    assert.deepEqual(ids(), [p3, base, p2]);
    assert.equal(S.movePass(p3, 0), false, 'no-op moves make no undo step');
    assert.ok(log.some((e) => e.ev === 'look' && e.op === 'movePass' && e.from === 1 && e.to === 0));

    S.selectPass(p2);
    S.addTool('exposure', 'subject', null, { stops: 0.5 });
    const copy = oneStep('duplicatePass', () => S.duplicatePass(p2));
    assert.deepEqual(ids(), [p3, base, p2, copy.id]);
    assert.equal(S.activePassId, copy.id, 'the copy is active');
    assert.equal(S.getPass(copy.id).name, 'Pass 2 copy');
    assert.notEqual(S.getPass(copy.id).tools[0].id, S.getPass(p2).tools[0].id, 'the copy has fresh tool ids');

    oneStep('removePass', () => S.removePass(copy.id));
    assert.deepEqual(ids(), [p3, base, p2]);
    assert.equal(S.activePassId, p2, 'removing the active pass activates the one below it');
    // A look keeps at least one pass.
    S.removePass(p3); S.removePass(base);
    assert.deepEqual(ids(), [p2]);
    const d2 = steps();
    assert.equal(S.removePass(p2), false);
    assert.equal(steps(), d2);
  } finally { env.dispose(); }
});

test('state: addLookAsPass stacks a saved look on top, by value, at half its strength, all or nothing', () => {
  const { env, S, LS, log, ids, steps, oneStep } = passEnv();
  try {
    S.init(null);
    const base = S.pass().id;
    S.addTool('contrast', 'subject', null, { amount: 0.2 });
    // A saved look: one pass with two tools, a Top tool, strength 80%.
    const saved = LS.look.create('Warm Ops');
    LS.look.addTool(saved, 'exposure', 'subject', { stops: 0.4 });
    LS.look.addTool(saved, 'warmCool', 'post', { temperature: 30 });
    LS.look.addTool(saved, 'letterbox', 'top', {});
    saved.strength = 0.8;
    const savedIds = new Set([saved.passes[0].id].concat(LS.look.allTools(saved).map((t) => t.id)));
    const before = JSON.stringify(saved);

    const added = oneStep('addLookAsPass', () => S.addLookAsPass(saved));
    assert.equal(added.length, 1);
    const p = S.getPass(added[0].id);
    assert.deepEqual(ids(), [base, p.id], 'stacked on top');
    assert.equal(S.activePassId, p.id, 'the new pass is active');
    assert.equal(S.historyInfo().undoLabel, 'Stack “Warm Ops”');
    assert.equal(p.name, 'Warm Ops');
    assert.equal(p.source, 'original', 'a stacked look starts from the original');
    assert.ok(Math.abs(p.opacity - 0.5 * 0.8) < 1e-9, '50% of the saved strength');
    assert.equal(p.blend, 'normal');
    assert.deepEqual(Array.from(p.tools, (t) => t.type), ['exposure', 'warmCool', 'letterbox'], 'its Top tool joins the pass');
    assert.equal(p.tools[2].stage, 'post', '… at its default stage');
    assert.equal(S.look.top.tools.length, 0, "the current look's Top group is untouched");
    for (const id of [p.id].concat(p.tools.map((t) => t.id))) assert.ok(!savedIds.has(id), 'fresh id ' + id);
    assert.equal(JSON.stringify(saved), before, 'the saved look itself is not modified');
    assert.ok(log.some((e) => e.ev === 'look' && e.kind === 'structure' && e.op === 'addLook' && e.passId === p.id && e.passIds.length === 1));

    // With the BOTTOM pass active (as after loading a stack, or while editing it), a stacked look
    // still goes on top of the stack, and its top pass becomes active.
    S.selectPass(base);
    const two = LS.look.create('Duo');
    LS.look.addTool(two, 'exposure', 'subject', { stops: -0.3 });
    const glow = LS.look.addPass(two, { name: 'Glow', opacity: 0.6, blend: 'screen', source: 'previous' });
    LS.look.addTool(two, 'glow', 'matte', {}, null, { passId: glow.id });
    const onTop = oneStep('addLookAsPass(two passes, bottom pass active)', () => S.addLookAsPass(two));
    assert.deepEqual(ids(), [base, p.id].concat(Array.from(onTop, (q) => q.id)), 'appended on top of the stack');
    const [d0, d1] = Array.from(onTop, (q) => S.getPass(q.id));
    assert.equal(S.activePassId, d1.id, 'the top new pass is active');
    assert.deepEqual([d0.name, d1.name], ['Base · Duo', 'Glow · Duo'], 'names: "<pass> · <look>"');
    // The whole block at half strength: b_k = 0.5 w_k / (1 - 0.5 sum_{j>k} w_j), the sum over the passes
    // above that cover pass k. Glow reads the Base and screens, so it covers none of it: w = [1, 0.6].
    assert.ok(Math.abs(d1.opacity - 0.3) < 1e-12);
    assert.ok(Math.abs(d0.opacity - 0.5) < 1e-12);
    assert.deepEqual([d0.source, d1.blend, d1.source], ['original', 'screen', 'previous']);
    // An explicit index is honoured.
    const more = oneStep('addLookAsPass(two passes, index 0)', () => S.addLookAsPass(two, 0));
    assert.deepEqual(ids().slice(0, 2), Array.from(more, (q) => q.id), 'inserted at the bottom');
    assert.equal(S.activePassId, more[1].id, 'the top new pass is active');
    // v1 looks stack too; junk adds nothing.
    const v1 = { format: 'gfxr.look', version: 1, name: 'Old', strength: 1, tools: [{ type: 'exposure', stage: 'subject', params: { stops: 1 } }] };
    const fromV1 = S.addLookAsPass(v1);
    assert.equal(fromV1.length, 1);
    assert.equal(S.getPass(fromV1[0].id).opacity, 0.5);
    assert.equal(S.addLookAsPass(null), null);

    // Nothing to stack (no tool changes the image), or not room for every pass: nothing changes, no undo step.
    const h0 = steps(), snap0 = JSON.stringify(S.look);
    const blank = LS.look.create('Blank');
    LS.look.addTool(blank, 'exposure', 'subject', { stops: 0 });
    assert.equal(S.addLookAsPass(blank), null, 'nothing to stack');
    assert.equal(steps(), h0);
    assert.equal(JSON.stringify(S.look), snap0);
    while (S.look.passes.length < LS.look.MAX_PASSES - 2) S.addPass();
    const h1 = steps(), snap1 = JSON.stringify(S.look), active = S.activePassId;
    const three = LS.look.clone(two);
    LS.look.addTool(three, 'letterbox', 'top', {}); // two passes + 'Top · Duo' = 3 passes, 2 free
    assert.equal(LS.look.passesFromLook(three).length, 3);
    assert.equal(S.addLookAsPass(three), null, 'all or nothing');
    assert.equal(JSON.stringify(S.look), snap1);
    assert.equal(S.activePassId, active);
    assert.equal(steps(), h1, 'no undo step');
    assert.equal(S.addLookAsPass(two).length, 2, 'two passes fit in two free places');
    assert.equal(S.look.passes.length, LS.look.MAX_PASSES);
  } finally { env.dispose(); }
});

test('state: tools go to the active pass or Top; selecting a tool switches pass; moves between a pass and Top', () => {
  const { env, S, LS, log, oneStep } = passEnv();
  try {
    S.init(null);
    const base = S.pass().id;
    const t1 = S.addTool('exposure', 'subject');
    assert.equal(S.passOfTool(t1.id).id, base, 'a new tool goes to the active pass');
    const p2 = S.addPass().id;
    assert.equal(S.selectedId, null, 'the selection stays with its pass: switching away deselects it');
    const t2 = S.addTool('contrast', 'subject');
    assert.equal(S.passOfTool(t2.id).id, p2);
    const box = oneStep('addTool(top)', () => S.addTool('letterbox', 'top'));
    assert.equal(S.getTool(box.id).stage, 'top');
    assert.equal(S.passOfTool(box.id), null, 'Top tools are in the look\'s Top group, not in a pass');
    assert.deepEqual(Array.from(S.look.top.tools, (t) => t.id), [box.id]);
    assert.equal(S.activePassId, p2, 'adding to Top keeps the active pass');
    assert.ok(log.some((e) => e.ev === 'look' && e.op === 'add' && e.toolId === box.id && e.passId === null));

    // Stage lists: the active pass, another pass, Top.
    const list = (stage, passId) => Array.from(S.stageTools(stage, passId), (t) => t.id);
    assert.deepEqual(list('subject'), [t2.id]);
    assert.deepEqual(list('subject', base), [t1.id]);
    assert.deepEqual(list('top'), [box.id]);
    assert.equal(S.indexInStage(S.getTool(t1.id)), 0, 'indexInStage looks in the tool\'s own pass');

    // Selecting a tool in another pass makes that pass active ('pass' before 'select').
    log.length = 0;
    S.select(t1.id);
    assert.equal(S.activePassId, base);
    assert.deepEqual(log.map((e) => [e.ev, e.id]), [['pass', base], ['select', t1.id]]);
    // A Top tool keeps the active pass; switching pass keeps a Top tool selected.
    S.select(box.id);
    assert.equal(S.activePassId, base);
    S.selectPass(p2);
    assert.equal(S.selectedId, box.id, 'Top tools stay selected across passes');
    // A tool of the old pass is deselected when another pass becomes active.
    S.select(t2.id);
    log.length = 0;
    S.selectPass(base);
    assert.equal(S.selectedId, null);
    assert.deepEqual(log.map((e) => [e.ev, e.id]), [['pass', base], ['select', null]]);

    // Out of Top into the active pass, and into Top from a pass.
    S.selectPass(p2);
    oneStep('moveTool(top -> post)', () => S.moveTool(box.id, 'post'));
    assert.equal(S.passOfTool(box.id).id, p2, 'out of Top: into the active pass');
    assert.equal(S.getTool(box.id).stage, 'post');
    assert.equal(S.look.top.tools.length, 0);
    oneStep('moveTool(pass -> top)', () => S.moveTool(t1.id, 'top'));
    assert.equal(S.passOfTool(t1.id), null);
    assert.deepEqual(Array.from(S.look.top.tools, (t) => [t.id, t.stage]), [[t1.id, 'top']]);
    // Between home stages a tool stays in its own pass (even when another pass is active).
    S.selectPass(base);
    assert.equal(S.moveTool(box.id, 'subject'), false, 'letterbox only lives in Post (and Top)');
    const edge = S.addTool('edgeSoftness', 'lens');
    assert.equal(S.moveTool(edge.id, 'post'), false, 'a lens-only tool cannot go to Post');
    assert.equal(S.moveTool(edge.id, 'top'), true, '… but Top takes any tool');
    assert.deepEqual(Array.from(S.stageTools('top'), (t) => t.id), [t1.id, edge.id]);
    assert.equal(S.moveTool(edge.id, 'top', 0), true, 'reorder inside Top');
    assert.deepEqual(Array.from(S.stageTools('top'), (t) => t.id), [edge.id, t1.id]);
    const dup = S.duplicateTool(edge.id);
    assert.equal(S.passOfTool(dup.id), null, 'a duplicated Top tool stays in Top');
    assert.deepEqual(Array.from(S.stageTools('top'), (t) => t.id), [edge.id, dup.id, t1.id]);
    // addTool into a stage the tool can't take falls back to its default stage, in the active pass.
    const fb = S.addTool('edgeSoftness', 'post');
    assert.equal(S.getTool(fb.id).stage, 'lens');
    assert.equal(S.passOfTool(fb.id).id, base);
    // Removing the selected tool selects its neighbour in the same stage of the same container.
    S.select(dup.id);
    S.removeTool(dup.id);
    assert.equal(S.selectedId, t1.id);
  } finally { env.dispose(); }
});

test('state: setLook and undo pick a sensible active pass', () => {
  const { env, S, LS } = passEnv();
  try {
    S.init(null);
    // A saved stack as a New look makes it: an empty Base, a pass with tools, an empty pass on top.
    const look = LS.look.create('Stack');
    const mid = LS.look.addPass(look, { name: 'Pass 2', opacity: 0.5 });
    const t = LS.look.addTool(look, 'contrast', 'subject', { amount: 0.2 }, null, { passId: mid.id });
    const lid = LS.look.addPass(look, { name: 'Pass 3', opacity: 0.5 });
    S.setLook(look);
    assert.equal(S.activePassId, mid.id, 'a loaded look opens on its topmost pass that holds a tool');
    S.selectPass(look.passes[0].id);
    S.setLook(look, { label: 'Reload' });
    assert.equal(S.activePassId, mid.id, 'also when it is loaded again (the pass being edited does not carry over)');
    // Every pass empty: the topmost.
    const empty = LS.look.create('Empty');
    const emptyTop = LS.look.addPass(empty, { name: 'Up' });
    S.setLook(empty);
    assert.equal(S.activePassId, emptyTop.id, 'no tools anywhere: the topmost pass');
    S.setLook(LS.look.create('Other'));
    assert.equal(S.activePassId, S.look.passes[0].id);
    // A tool in the top pass, and a disabled one: any tool counts.
    const both = LS.look.clone(look);
    const off = LS.look.addTool(both, 'exposure', 'subject', { stops: 0.4 }, null, { passId: lid.id });
    off.enabled = false;
    S.setLook(both);
    assert.equal(S.activePassId, lid.id);
    // opts.passId wins, then the selected tool's pass.
    S.setLook(look, { select: t.id, passId: look.passes[0].id });
    assert.equal(S.activePassId, look.passes[0].id, 'opts.passId first');
    assert.equal(S.selectedId, null, 'a selected tool outside that pass is dropped');
    S.setLook(look, { select: t.id });
    assert.equal(S.activePassId, mid.id, 'the selected tool decides the pass');
    assert.equal(S.selectedId, t.id);
    S.setLook(look, { passId: look.passes[0].id });
    assert.equal(S.activePassId, look.passes[0].id);
    // Undo of the loads walks back through the passes that were active.
    S.undo();
    assert.equal(S.activePassId, mid.id);
    assert.equal(S.selectedId, t.id);
    S.undo();
    assert.equal(S.activePassId, look.passes[0].id, 'undo returns to the pass that was being edited');
    S.undo();
    assert.equal(S.activePassId, lid.id);
    S.undo();
    assert.equal(S.look.name, 'Other');
    assert.equal(S.activePassId, S.look.passes[0].id);
    S.redo();
    assert.equal(S.activePassId, lid.id, 'redo too');
    // A legacy chain is one pass: commands work on it unchanged.
    S.setLook({ format: 'gfxr.look', version: 1, name: 'V1', tools: [{ id: 't_a', type: 'exposure', stage: 'subject', params: { stops: 1 } }] });
    assert.equal(S.look.passes.length, 1);
    assert.equal(S.activePassId, S.look.passes[0].id);
    assert.equal(S.passOfTool('t_a').id, S.activePassId);
    assert.ok(!('tools' in S.look), 'the Studio holds version 2 looks only');
  } finally { env.dispose(); }
});

test('state: Cmd/Ctrl+Z and redo work while a <select> has focus (a pass blend); text fields keep their native undo', () => {
  const { env, S } = passEnv();
  try {
    S.init(null);
    S.installKeyboard();
    env.state.body = { tagName: 'BODY' };
    const keydown = env.listeners.document.filter((l) => l.type === 'keydown').map((l) => l.fn);
    assert.equal(keydown.length, 1);
    const press = (target, o) => {
      const e = Object.assign({ key: '', code: '', altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, repeat: false, target, defaultPrevented: false }, o);
      e.preventDefault = () => { e.defaultPrevented = true; };
      keydown[0](e);
      return e;
    };
    const p2 = S.addPass({ name: 'Grade' }).id;
    S.setPass(p2, { blend: 'multiply' }, { final: true });
    const blend = () => S.getPass(p2).blend;
    const select = { tagName: 'SELECT', closest: () => null };
    // A <select> keeps the focus after a choice (Chrome): Cmd+Z there undoes the look.
    let e = press(select, { key: 'z', metaKey: true });
    assert.equal(blend(), 'normal', 'Cmd+Z on the blend select undoes the blend change');
    assert.equal(e.defaultPrevented, true);
    press(select, { key: 'z', metaKey: true, shiftKey: true });
    assert.equal(blend(), 'multiply', 'Shift+Cmd+Z redoes it');
    press(select, { key: 'z', ctrlKey: true });
    assert.equal(blend(), 'normal', 'Ctrl+Z');
    press(select, { key: 'y', ctrlKey: true });
    assert.equal(blend(), 'multiply', 'Ctrl+Y');
    // A text field keeps its own (native) undo: the look is left alone.
    for (const field of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'INPUT', type: 'search' }, { tagName: 'TEXTAREA' }]) {
      e = press(field, { key: 'z', metaKey: true });
      assert.equal(blend(), 'multiply', field.tagName + ' ' + (field.type || '') + ': no look undo');
      assert.equal(e.defaultPrevented, false);
      press(field, { key: 'y', ctrlKey: true });
    }
    // The other shortcuts still treat a select as typing (E, Delete… do nothing there).
    const box = S.addTool('letterbox', 'top', null, {});
    press(select, { key: 'e' });
    press(select, { key: 'Delete' });
    assert.equal(S.getTool(box.id).enabled, true);
  } finally { env.dispose(); }
});

test('state: undo steps that change nothing are dropped (a gesture back where it began, a quick double toggle, a LUT session back on its LUT)', async () => {
  const { env, S, LS, steps } = passEnv();
  try {
    S.init(null);
    const depth = () => { let n = 0; while (S.undo()) n++; for (let i = 0; i < n; i++) S.redo(); return n; };
    const tool = S.addTool('warmCool', 'post', null, { temperature: 10, tint: 0 });
    const d0 = depth(), look0 = JSON.stringify(S.look);

    // (1) An eyedropper drag cancelled half-way (K6): live edits, then the old values written back as the final edit.
    let h = steps();
    S.setParams(tool.id, { temperature: 40, tint: 12 }, { final: false, source: 'pick' });
    assert.equal(steps() - h, 1, 'the drag makes a step');
    S.setParams(tool.id, { temperature: 55, tint: 20 }, { final: false, source: 'pick' });
    S.setParams(tool.id, { temperature: 10, tint: 0 }, { final: true, source: 'pick' });
    assert.equal(steps() - h, 2, "dropping the step emits 'history'");
    assert.equal(S.historyInfo().undoLabel, 'Add Warm / Cool', 'the step is gone');
    assert.equal(depth(), d0, 'the undo stack is as long as before the drag');
    assert.equal(JSON.stringify(S.look), look0);
    // A slider gesture that wanders and comes back: no step either; a real change still makes one.
    S.setParam(tool.id, 'temperature', 30, { final: false });
    S.setParam(tool.id, 'temperature', 10, { final: false });
    S.setParam(tool.id, 'temperature', 10, { final: true });
    assert.equal(depth(), d0);
    S.setParam(tool.id, 'temperature', 30, { final: false });
    S.setParam(tool.id, 'temperature', 10, { final: false }); // back at the start mid-drag…
    S.setParam(tool.id, 'temperature', 25, { final: true });  // …then on to a new value: one step
    assert.equal(depth(), d0 + 1);
    assert.equal(S.getTool(tool.id).params.temperature, 25);
    S.undo();
    assert.equal(S.getTool(tool.id).params.temperature, 10, 'one undo goes back to the start');
    assert.equal(depth(), d0, 'the undone step waits in redo');
    assert.equal(S.historyInfo().redoLabel, 'Warm / Cool: Temperature');

    // An edit that sets what is already there makes no step and keeps the redo steps.
    h = steps();
    S.setParams(tool.id, { temperature: 10 }, { final: true });
    S.setStrength(S.look.strength, { final: true });
    assert.equal(steps(), h, "no 'history' for an edit that changes nothing");
    assert.equal(S.canRedo(), true, 'redo is still there');
    assert.equal(S.redo(), true);
    assert.equal(S.getTool(tool.id).params.temperature, 25);
    S.undo();

    // (2) A pass source toggled twice (or a blend A -> B -> A) within MERGE_MS: no step.
    const p2 = S.addPass({ name: 'Grade' }).id;
    const d1 = depth();
    S.setPass(p2, { source: 'original' }, { final: true, source: 'passes' });
    S.setPass(p2, { source: 'previous' }, { final: true, source: 'passes' });
    assert.equal(depth(), d1, 'source toggled twice: no step');
    S.setPass(p2, { blend: 'screen' }, { final: true });
    S.setPass(p2, { blend: 'normal' }, { final: true });
    assert.equal(depth(), d1, 'blend A -> B -> A: no step');
    S.setStrength(0.5, { final: false });
    S.setStrength(1, { final: true });
    assert.equal(depth(), d1, 'a strength drag back to 100%: no step');
    // Two separate steps (beyond MERGE_MS, or with another edit between) are never merged or dropped.
    S.setPass(p2, { source: 'original' }, { final: true });
    await tick(760);
    S.setPass(p2, { source: 'previous' }, { final: true });
    assert.equal(depth(), d1 + 2, 'two toggles 760 ms apart are two steps');
    S.undo();
    assert.equal(S.getPass(p2).source, 'original', 'the first undo goes back to the middle state');
    S.redo();
    S.setPass(p2, { source: 'original' }, { final: true });
    S.toggleTool(tool.id, false);
    S.setPass(p2, { source: 'previous' }, { final: true });
    assert.equal(depth(), d1 + 5, 'another edit in between: three steps');

    // (3) A LUT browsing session that ends on the LUT it started with: no step; one that moves: one step.
    S.selectPass(S.look.passes[0].id);
    const lut = S.addTool('lut', 'post', null, { lut: LS.lutLibrary.ref('warm-print') });
    const d2 = depth();
    const sess = env.sb.ChimeraFXUI.luts.pickSession(lut.id);
    assert.equal(sess.pick('steel-blue'), true);
    sess.pick('golden-hour');
    sess.pick('warm-print');
    sess.finish();
    assert.equal(depth(), d2, 'a session back on its first LUT adds no step');
    assert.equal(S.getTool(lut.id).params.lut.builtin, 'warm-print');
    const sess2 = env.sb.ChimeraFXUI.luts.pickSession(lut.id);
    sess2.pick('steel-blue');
    sess2.pick('golden-hour');
    sess2.finish();
    assert.equal(depth(), d2 + 1, 'a session that changes the LUT is one step');
    S.undo();
    assert.equal(S.getTool(lut.id).params.lut.builtin, 'warm-print');
  } finally { env.dispose(); }
});

/** A sandbox that can render: the vm has no DOM, so ImageData is provided. */
function loadRenderableUI() {
  const env = loadBuiltUI();
  env.sb.ImageData = class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
  return env;
}

test('renderer: previews every pass and Top; strength re-renders only with active Top tools; renderBefore', async () => {
  const env = loadRenderableUI();
  try {
    const UI = env.sb.ChimeraFXUI, S = UI.state, R = UI.renderer, LS = env.sb.ChimeraFX;
    const W = 96, Hh = 54, rgba = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      rgba[p] = 30 + x * 2; rgba[p + 1] = 40 + y * 3; rgba[p + 2] = 200 - x; rgba[p + 3] = 255;
    }
    const frames = [];
    S.on('frame', (f) => frames.push(f));
    async function nextFrame(n) {
      const want = frames.length + 1;
      for (let i = 0; i < 200 && frames.length < want; i++) await tick(5);
      assert.ok(frames.length >= want, (n || 'render') + ': a frame arrived');
      return frames[frames.length - 1];
    }
    // What the preview must show: the whole look rendered on the proxy, encoded with encodeStrength.
    const expected = () => {
      const P = R.preview;
      const img = LS.render(P.img, S.look, { quality: 'preview', lutSize: 41, original: P.original });
      return LS.image.toRGBA8(img, { original: P.rgba, strength: LS.look.encodeStrength(S.look) });
    };
    const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

    S.init(null);
    R.setImage({ width: W, height: Hh, data: rgba, name: 'grad', keepFull: true });
    await nextFrame('first frame');

    // Two passes (the upper one Soft Light from the original), a letterbox in Top, strength 50%.
    S.addTool('exposure', 'subject', null, { stops: 0.7 });
    const p2 = S.addPass({ source: 'original', blend: 'softLight', opacity: 0.6 }).id;
    S.addTool('contrast', 'subject', null, { amount: 0.4 });
    const box = S.addTool('letterbox', 'top', null, {});
    S.setStrength(0.5, { final: true });
    let f = await nextFrame('passes + Top');
    assert.equal(maxDiff(f.imageData.data, expected()), 0, 'the preview equals the engine render of the whole look');
    assert.equal(f.imageData.data[0] + f.imageData.data[1] + f.imageData.data[2], 0, 'the letterbox in Top stays black at 50% strength');

    // Strength with active Top tools: a re-render (flatten + Top), not just a re-encode.
    let n = R.renderCount;
    S.setStrength(0.3, { final: true });
    f = await nextFrame('strength with Top');
    assert.equal(R.renderCount, n + 1, 're-rendered');
    assert.equal(maxDiff(f.imageData.data, expected()), 0);

    // Without active Top tools a strength change only re-encodes the last render.
    S.toggleTool(box.id, false);
    await nextFrame('Top off');
    n = R.renderCount;
    S.setStrength(0.8, { final: true });
    f = await nextFrame('strength without Top');
    assert.equal(R.renderCount, n, 'encode only');
    assert.equal(maxDiff(f.imageData.data, expected()), 0);

    // Pass settings: opacity re-renders; a name doesn't.
    n = R.renderCount;
    S.setPass(p2, { opacity: 0.9 }, { final: true });
    f = await nextFrame('pass opacity');
    assert.equal(R.renderCount, n + 1);
    assert.equal(maxDiff(f.imageData.data, expected()), 0);
    const count = frames.length;
    S.setPass(p2, { name: 'Renamed' }, { final: true });
    await tick(60);
    assert.equal(frames.length, count, 'renaming a pass renders nothing');

    // Thumbnails render the whole look the same way (on the thumbnail proxy).
    S.toggleTool(box.id, true);
    const th = R.renderThumb(S.look);
    const T = R.thumb;
    const thImg = LS.render(T.img, S.look, { quality: 'preview', lutSize: 25, original: T.original });
    assert.equal(maxDiff(th.data, LS.image.toRGBA8(thImg, { original: T.rgba, strength: LS.look.encodeStrength(S.look), dither: false })), 0);

    // The eyedropper cut: the image a tool receives (the preview proxy's size).
    const before = R.renderBefore(box.id);
    assert.equal(before.width, R.preview.width);
    assert.equal(before.height, R.preview.height);
    assert.equal(R.sessionFor('preview'), R.preview.session);
    assert.equal(R.renderOptions().focusPassId, S.activePassId);

    // Full resolution export: every pass, Top and strength, like the engine.
    const res = await R.exportFull(S.look).promise;
    const src = LS.image.fromInterleaved(rgba, W, Hh, { components: 4, bitDepth: 8 });
    src.alpha = null;
    const full = LS.image.toRGBA8(LS.render(src, S.look, { quality: 'final', original: { data: rgba, components: 4, bitDepth: 8 } }),
      { original: rgba, strength: LS.look.encodeStrength(S.look) });
    assert.ok(maxDiff(res.data, full) <= 1, 'the export renders the whole look');
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('scopes.histogram: exact Rec.709 luma bins, transparent pixels ignored', () => {
  const env = loadBuiltUI();
  try {
    const UI = env.sb.ChimeraFXUI;
    const px = [[255, 255, 255, 255], [0, 0, 0, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [9, 9, 9, 0]];
    const data = new Uint8ClampedArray(px.flat());
    const hist = UI.scopes.histogram(data, px.length, 1);
    assert.equal(hist.length, 256);
    const bins = (rgb) => Math.round(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]);
    const expected = new Array(256).fill(0);
    px.slice(0, 5).forEach((p) => { expected[bins(p)]++; });
    assert.deepEqual([...hist], expected);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});

test('host: Photoshop protocol (hello -> init + base64 image chunks, RPC, apply, cancel)', async () => {
  const sent = [];
  const env = loadBuiltUI({
    uxpHost: {
      postMessage(msg) {
        assert.equal(typeof msg, 'object', 'the page sends objects (the bridge stringifies them)');
        sent.push(JSON.parse(JSON.stringify(msg)));
      }
    }
  });
  const H = env.sb.ChimeraFXUI.host;
  const lastOf = (type) => sent.filter((m) => m.type === type).pop();
  try {
    const statuses = [];
    H.onStatus((s) => statuses.push(s));
    const ready = H.init();
    const hello = lastOf('cfx:hello');
    assert.ok(hello, 'cfx:hello sent');
    assert.equal(typeof hello.mid, 'string');
    assert.equal(typeof hello.version, 'number');

    // A 7x5 RGBA8 proxy, base64-encoded once and cut into slices at arbitrary offsets.
    const W = 7, Hh = 5, rgba = Buffer.alloc(W * Hh * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + 11) & 255;
    const b64 = rgba.toString('base64');
    const cuts = [0, 13, 59, b64.length];
    const chunks = cuts.slice(0, -1).map((c, i) => b64.slice(c, cuts[i + 1]));
    const info = { docName: 'Doc.psd', layerName: 'Layer 1', width: 1400, height: 1000, bitDepth: 16, mode: 'layer', profile: 'sRGB IEC61966-2.1', reedit: false };
    const settings = { strengthMode: 'opacity', lastLook: null, engineVersion: '0.1.0' };
    // An early chunk (before init), init as a JSON string, a duplicate, and a double-encoded chunk.
    env.message({ type: 'cfx:image-chunk', index: 2, data: chunks[2] });
    env.message(JSON.stringify({ type: 'cfx:init', info, look: null, settings, image: { width: W, height: Hh, chunks: chunks.length, format: 'rgba8' } }));
    env.message({ type: 'cfx:image-chunk', index: 0, data: chunks[0] });
    env.message({ type: 'cfx:image-chunk', index: 0, data: 'AAAA' });
    env.message(JSON.stringify(JSON.stringify({ type: 'cfx:image-chunk', index: 1, data: chunks[1] })));
    const res = await ready;
    assert.deepEqual(JSON.parse(JSON.stringify(res.info)), info);
    assert.equal(res.look, null);
    assert.equal(res.settings.strengthMode, 'opacity');
    assert.equal(res.image.width, W);
    assert.equal(res.image.height, Hh);
    assert.equal(res.image.data.length, W * Hh * 4);
    assert.ok(Buffer.from(res.image.data.buffer, res.image.data.byteOffset, res.image.data.length).equals(rgba), 'RGBA8 bytes decoded exactly');
    assert.equal(sent.filter((m) => m.type === 'cfx:hello').length, 1, 'no hello retries once the plugin answered');

    // RPC: storage.get / storage.set / file.open / file.save — answered by cfx:response with the same id.
    const answer = (method, reply) => {
      const req = lastOf('cfx:request');
      assert.equal(req.method, method);
      assert.equal(typeof req.id, 'string');
      env.message(Object.assign({ type: 'cfx:response', id: req.id }, reply));
      return req;
    };
    const got = H.storage.get('gfxr.userLooks');
    await tick();
    assert.deepEqual(answer('storage.get', { result: [{ name: 'A' }] }).params, { key: 'gfxr.userLooks' });
    assert.deepEqual(JSON.parse(JSON.stringify(await got)), [{ name: 'A' }]);

    const put = H.storage.set('gfxr.settings', { scopesOpen: true });
    await tick();
    assert.deepEqual(answer('storage.set', { result: true }).params, { key: 'gfxr.settings', value: { scopesOpen: true } });
    assert.equal(await put, true);

    const opened = H.openFile({ accept: ['.cube'] });
    assert.deepEqual(answer('file.open', { result: { name: 'warm.cube', text: 'LUT_3D_SIZE 2' } }).params, { accept: ['.cube'], binary: false });
    assert.deepEqual(JSON.parse(JSON.stringify(await opened)), { name: 'warm.cube', text: 'LUT_3D_SIZE 2' });

    const failed = H.openFile({ accept: ['.cfxlook', '.gfxrlook', '.json'] });
    answer('file.open', { error: 'Disk on fire' });
    await assert.rejects(failed, /Disk on fire/);

    const savedText = H.saveFile({ name: 'look.cube', text: 'TITLE "x"', mime: 'text/plain' });
    await tick();
    assert.deepEqual(answer('file.save', { result: { saved: true } }).params, { name: 'look.cube', mime: 'text/plain', text: 'TITLE "x"' });
    assert.equal(await savedText, true);

    const savedBin = H.saveFile({ name: 'a.bin', bytes: Uint8Array.of(1, 2, 3) });
    await tick();
    assert.equal(answer('file.save', { result: null }).params.base64, 'AQID', 'binary data travels as base64');
    assert.equal(await savedBin, false, 'a cancelled save resolves false');

    env.message({ type: 'cfx:status', text: 'Rendering…', busy: true });
    assert.deepEqual(statuses.filter((s) => s.phase === 'host').map((s) => [s.text, s.busy]), [['Rendering…', true]]);

    const look = { format: 'chimerafx.look', version: 1, name: 'Test', strength: 0.5, tools: [] };
    await H.apply(look, { strengthMode: 'opacity' });
    const apply = lastOf('cfx:apply');
    assert.deepEqual(apply.look, look);
    assert.deepEqual(apply.options, { strengthMode: 'opacity' });
    await H.cancel();
    assert.ok(lastOf('cfx:cancel'), 'cfx:cancel sent');

    const mids = sent.map((m) => m.mid);
    assert.ok(mids.every((m) => typeof m === 'string' && m.length > 0), 'every UI -> plugin message has a mid');
    assert.equal(new Set(mids).size, mids.length, 'mids are unique');
    assert.deepEqual([...new Set(sent.map((m) => m.type))].sort(), ['cfx:apply', 'cfx:cancel', 'cfx:hello', 'cfx:request']);
    assert.deepEqual(env.domAccess, []);
  } finally { env.dispose(); }
});
