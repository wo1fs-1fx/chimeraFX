#!/usr/bin/env node
/*
 * ChimeraFX build: concatenates the engine sources (classic scripts sharing the
 * global `ChimeraFX` namespace) into dist/chimerafx-engine.js, bundles ChimeraFX Studio
 * UI, and assembles the Photoshop UXP plugin folder in dist/plugin/.
 *
 * Zero dependencies — plain Node.
 *   node scripts/build.mjs            build everything
 *   node scripts/build.mjs --engine   engine bundle only
 */
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, statSync, cpSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const args = new Set(process.argv.slice(2));

/**
 * True when the script whose import.meta.url is `metaUrl` is the one Node was started with
 * (`node scripts/x.mjs`), not imported. Compares real paths: 'file://' + process.argv[1] never
 * matches on Windows (C:\...), in a folder whose path has a space or another character URLs
 * escape, or through a link, and the command then did nothing.
 */
export function isMainModule(metaUrl) {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl)); } catch (e) { return false; }
}

function listJs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => join(dir, f));
}

function readPkgVersion() {
  try { return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'; } catch { return '0.0.0'; }
}

export function engineSources() {
  return [
    ...listJs(join(ROOT, 'engine/src/core')),
    ...listJs(join(ROOT, 'engine/src/tools')),
    ...listJs(join(ROOT, 'engine/src/luts')),
  ];
}

// Bundles written under the names used before the rename to ChimeraFX (0.1.x): nothing
// reads them any more, and a stale bundle next to the current ones only misleads.
// Installers (.ccx) are never deleted: an older one is the user's way back.
// [folder in dist/, file name pattern]
const LEGACY_OUTPUTS = [
  ['.', /^gfxr-engine\.js$/],
  ['builder', /^gfxr-.*\.js$/],
  ['plugin', /^gfxr-engine\.js$/],
];

/** Deletes the pre-rename build outputs; returns their paths (relative to the project). */
export function removeLegacyOutputs() {
  const removed = [];
  for (const [sub, pattern] of LEGACY_OUTPUTS) {
    const dir = join(DIST, sub);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!pattern.test(f)) continue;
      rmSync(join(dir, f), { force: true });
      removed.push(relative(ROOT, join(dir, f)));
    }
  }
  return removed;
}

// What doesn't count as content when prepareOutDir looks at a folder: system clutter, and a git
// repository's own folder (a fresh clone of an empty repository is an empty folder to write in).
const NOT_CONTENT = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Gets output folder `dir` ready for a build that writes `entries` (file and folder names) into
 * it, and nothing else (npm run photopea, npm run effectcraft): those entries, left from an
 * earlier run, are removed; everything else stays (a publishing repository's .git, a CNAME, a
 * README…). A folder that holds other files but not `marker` (a file only that build writes) is
 * not an earlier output: it is refused with a one-line Error, and nothing in it is touched.
 * `what` names the build in that message. Creates the folder when it is missing.
 */
export function prepareOutDir(dir, entries, marker, what) {
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new Error(dir + ' is a file, not a folder: choose a folder for --out');
    const present = readdirSync(dir);
    if (!present.includes(marker) && present.some((f) => !NOT_CONTENT.has(f))) {
      throw new Error(dir + ' already holds other files and none from an earlier ' + what + ' (no ' + marker + '): choose a new or empty folder for --out');
    }
    for (const e of entries) rmSync(join(dir, e), { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
}

/**
 * ChimeraFX's license and the notices for what others made: they go with every copy of the engine
 * or the Studio, so each build puts them into its folder.
 */
export const LICENSE_FILES = Object.freeze(['LICENSE', 'THIRD_PARTY_NOTICES.md']);
export function copyLicenses(dir) {
  for (const f of LICENSE_FILES) cpSync(join(ROOT, f), join(dir, f));
}

export function buildEngine() {
  const removed = removeLegacyOutputs();
  const files = engineSources();
  const version = readPkgVersion();
  const parts = [
    `/*! ChimeraFX engine v${version} — built ${new Date().toISOString()} — do not edit; edit engine/src/* and run node scripts/build.mjs */`,
  ];
  for (const f of files) {
    parts.push(`\n/* ---- ${relative(ROOT, f)} ---- */\n` + readFileSync(f, 'utf8'));
  }
  parts.push(`\n;(function (LS) { if (LS) { LS.VERSION = ${JSON.stringify(version)}; } if (typeof module !== 'undefined' && module && module.exports) module.exports = LS; })(globalThis.ChimeraFX);\n`);
  mkdirSync(DIST, { recursive: true });
  const out = join(DIST, 'chimerafx-engine.js');
  writeFileSync(out, parts.join('\n'));
  return { out, files, removed };
}

export function buildUI() {
  const uiDir = join(ROOT, 'ui');
  if (!existsSync(join(uiDir, 'index.html'))) return null;
  const files = listJs(join(uiDir, 'src'));
  const bundle = files.map((f) => `\n/* ---- ${relative(ROOT, f)} ---- */\n` + readFileSync(f, 'utf8')).join('\n');
  const outDir = join(DIST, 'builder');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'chimerafx-ui.js'), bundle);
  cpSync(join(DIST, 'chimerafx-engine.js'), join(outDir, 'chimerafx-engine.js'));
  // index.html in ui/ loads src/*.js individually for development; the dist
  // copy loads the two bundles instead.
  let html = readFileSync(join(uiDir, 'index.html'), 'utf8');
  html = html.replace(/<!-- DEV-SCRIPTS -->[\s\S]*?<!-- \/DEV-SCRIPTS -->/,
    '<script src="chimerafx-engine.js"></script>\n  <script src="chimerafx-ui.js"></script>');
  writeFileSync(join(outDir, 'index.html'), html);
  for (const extra of ['styles.css', 'assets', 'fonts']) {
    const p = join(uiDir, extra);
    if (existsSync(p)) cpSync(p, join(outDir, extra), { recursive: true });
  }
  copyLicenses(outDir);
  return { outDir, files };
}

const FONT_TYPES = { '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf' };

/**
 * The stylesheet for the plugin's page: every url(fonts/…) becomes a data: URL (the
 * Studio runs there as a file: document, and WebView2 refuses @font-face files from
 * file: origins). Anything else that would load a file (another url(), @import) is an
 * error; data: URLs and #fragment references stay as they are.
 */
export function inlineCssUrls(css, baseDir) {
  if (/@import\b/i.test(css)) throw new Error('styles.css uses @import, which the plugin page cannot load');
  const out = css.replace(/url\(\s*(["']?)(fonts\/[^"')\s]+)\1\s*\)/g, (m, q, rel) => {
    const type = FONT_TYPES[extname(rel).toLowerCase()];
    if (!type) throw new Error(`styles.css: url(${rel}) is not a font file`);
    const file = join(baseDir, rel);
    if (!existsSync(file)) throw new Error(`styles.css: url(${rel}) does not exist in ${relative(ROOT, baseDir) || '.'}`);
    return `url("data:${type};base64,${readFileSync(file).toString('base64')}")`;
  });
  const left = [...out.matchAll(/url\(\s*["']?([^"')\s]*)/g)].map((m) => m[1]).filter((u) => !/^(data:|#)/i.test(u));
  if (left.length) throw new Error(`styles.css still references ${left.join(', ')}: the plugin page can only use data: URLs`);
  return out;
}

/**
 * The plugin's Studio page is one self-contained HTML file: the stylesheet (with its
 * fonts as data: URLs) and both bundles are inlined, so the Photoshop WebView never
 * has to resolve sub-resources next to a plugin:/ page.
 */
export function inlineStudio(builderDir) {
  let html = readFileSync(join(builderDir, 'index.html'), 'utf8');
  const inline = (tag, file, transform) => {
    let code = readFileSync(join(builderDir, file), 'utf8');
    if (transform) code = transform(code);
    if (new RegExp('</' + tag, 'i').test(code)) throw new Error(`${file} contains "</${tag}" and cannot be inlined`);
    return `<${tag}>\n${code}\n</${tag}>`;
  };
  const swaps = [
    ['<link rel="stylesheet" href="styles.css">', () => inline('style', 'styles.css', (css) => inlineCssUrls(css, builderDir))],
    ['<script src="chimerafx-engine.js"></script>', () => inline('script', 'chimerafx-engine.js')],
    ['<script src="chimerafx-ui.js"></script>', () => inline('script', 'chimerafx-ui.js')],
  ];
  for (const [tag, make] of swaps) {
    if (!html.includes(tag)) throw new Error(`builder/index.html: missing ${tag}`);
    html = html.replace(tag, make); // a function, so "$" in the code is never a replacement pattern
  }
  if (/<(script|link)\b[^>]*\b(src|href)=/i.test(html)) throw new Error('builder/index.html still references an external file');
  return html;
}

export function buildPlugin() {
  const src = join(ROOT, 'photoshop');
  if (!existsSync(join(src, 'manifest.json'))) return null;
  const outDir = join(DIST, 'plugin');
  rmSync(outDir, { recursive: true, force: true });
  cpSync(src, outDir, { recursive: true });
  cpSync(join(DIST, 'chimerafx-engine.js'), join(outDir, 'chimerafx-engine.js'));
  copyLicenses(outDir);
  if (existsSync(join(DIST, 'builder', 'index.html'))) {
    mkdirSync(join(outDir, 'builder'), { recursive: true });
    writeFileSync(join(outDir, 'builder', 'index.html'), inlineStudio(join(DIST, 'builder')));
    // The fonts travel inside that page; their licences go with the plugin (fonts/OFL.txt).
    const fonts = join(DIST, 'builder', 'fonts');
    const licences = existsSync(fonts) ? readdirSync(fonts).filter((f) => /\.txt$/i.test(f)) : [];
    if (licences.length) mkdirSync(join(outDir, 'fonts'), { recursive: true });
    for (const f of licences) cpSync(join(fonts, f), join(outDir, 'fonts', f));
  }
  const manifestPath = join(outDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = readPkgVersion();
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { outDir };
}

if (isMainModule(import.meta.url)) {
  const e = buildEngine();
  if (e.removed.length) console.log(`removed stale outputs: ${e.removed.join(', ')}`);
  console.log(`engine: ${relative(ROOT, e.out)} (${e.files.length} sources, ${(statSync(e.out).size / 1024).toFixed(0)} KB)`);
  if (!args.has('--engine')) {
    const u = buildUI();
    if (u) console.log(`builder: ${relative(ROOT, u.outDir)} (${u.files.length} ui sources)`);
    const p = buildPlugin();
    if (p) console.log(`plugin: ${relative(ROOT, p.outDir)}`);
  }
}
