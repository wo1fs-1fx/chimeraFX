#!/usr/bin/env node
/*
 * ChimeraFX for Photopea: writes a static copy of ChimeraFX Studio that can be hosted anywhere
 * on HTTPS (GitHub Pages works), and prints how to add it to Photopea (docs/PHOTOPEA.md).
 *
 *   node scripts/photopea.mjs <base URL> [--out <dir>] [--name <name>] [--size <w>x<h>] [--no-build]
 *   npm run photopea -- https://<you>.github.io/<repo>/
 *
 * <base URL> is the address the folder will be served from. The folder (default dist/web/) gets:
 *   index.html, chimerafx-engine.js, chimerafx-ui.js, styles.css   the Studio (from dist/builder)
 *   fonts/            archivo-var.woff (the font styles.css loads) and its license, OFL.txt
 *   LICENSE, THIRD_PARTY_NOTICES.md   ChimeraFX's license, and the notices for what others made
 *   icon.png          the plugin icon (dark glyph: Photopea recolours it for its theme)
 *   chimerafx.json    the plugin descriptor: drop it onto Photopea, or upload it to the
 *                     plugin gallery (Window › Plugins › Add Plugin)
 *   photopea.html     a page with the ready "Open Photopea with ChimeraFX" link (bookmark it)
 *   sample/           the photo the Studio opens on in a browser, unmodified, and sample.json:
 *                     its file, title, author, source and license, which the Studio shows with it
 *                     (photopea/sample/; THIRD_PARTY_NOTICES.md)
 *   .nojekyll         GitHub Pages serves the files as they are
 * Without a base URL the folder is still written (photopea.html works out the address from
 * where it is served), and the printed links use a placeholder.
 * A re-run replaces only these files, so the folder can be the repository it is published from
 * (its .git, a CNAME or a README stay). --out takes a new or empty folder, or one an earlier run
 * wrote: a folder that holds other files and no photopea.html is refused.
 */
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEngine, buildUI, isMainModule, prepareOutDir } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Photopea right-aligns the panel to its plugin bar (about 634 px from the window's right edge,
// with its ad column) and puts its top 104 px down, without keeping it on screen: 1080 × 760
// fits a window of 1714 × 864 or more (a full-width window on a 1728-px-wide screen). In a
// smaller window the Studio lays itself out in the part that shows (ui/src/10-host.js).
export const DEFAULT_SIZE = { w: 1080, h: 760 };
const PLACEHOLDER = 'https://YOUR-NAME.github.io/YOUR-REPO/';
const STUDIO_FILES = ['index.html', 'chimerafx-engine.js', 'chimerafx-ui.js', 'styles.css'];
/** The hosted Studio's sample photo and its credit (sample.json), copied as they are. */
export const SAMPLE_DIR = join(ROOT, 'photopea', 'sample');

/** Normalises the hosted base URL (absolute http(s), ending in '/'); throws on anything else. */
export function normalizeBase(base) {
  let u;
  try { u = new URL(String(base)); } catch { throw new Error('Not a URL: ' + base); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The base URL must start with https:// (or http:// for local tests): ' + base);
  u.search = '';
  u.hash = '';
  if (!u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/[^/]*\.html?$/i, '/').replace(/([^/])$/, '$1/');
  return u.href;
}

/** The plugin entry Photopea reads (environment.plugins[], the gallery, or a dropped .json). */
export function pluginEntry(base, opts = {}) {
  const b = normalizeBase(base);
  const size = opts.size || DEFAULT_SIZE;
  return {
    name: opts.name || 'ChimeraFX',
    url: b + 'index.html?host=photopea',
    // "===" asks Photopea to recolour a dark icon for its light and dark themes.
    icon: '===' + b + 'icon.png',
    w: size.w,
    h: size.h
  };
}

/** https://www.photopea.com#<config>: opens Photopea with ChimeraFX in its plugin bar (bookmark it). */
export function photopeaUrl(entry) {
  return 'https://www.photopea.com#' + encodeURIComponent(JSON.stringify({ environment: { plugins: [entry] } }));
}

/**
 * Writes the hostable folder from dist/builder (build it first). Returns the list of files written.
 * Only those are replaced: anything else in the folder stays (the .git of the repository it is
 * published from, a CNAME, a README…). A folder that holds other files but no photopea.html (so
 * it isn't an earlier output) is refused (scripts/build.mjs prepareOutDir).
 */
export function writeWebFolder(outDir, base, opts = {}) {
  const builder = join(ROOT, 'dist', 'builder');
  for (const f of STUDIO_FILES) {
    if (!existsSync(join(builder, f))) throw new Error('dist/builder/' + f + ' is missing (run: node scripts/build.mjs)');
  }
  const studio = readdirSync(builder);
  const written = studio.concat(['icon.png', 'photopea.html', '.nojekyll', 'chimerafx.json', 'sample']);
  prepareOutDir(outDir, written, 'photopea.html', 'npm run photopea');
  for (const f of studio) cpSync(join(builder, f), join(outDir, f), { recursive: true });
  copyFileSync(join(ROOT, 'photoshop', 'icons', 'panel-light@2x.png'), join(outDir, 'icon.png'));
  copyFileSync(join(ROOT, 'photopea', 'bookmark.html'), join(outDir, 'photopea.html'));
  cpSync(SAMPLE_DIR, join(outDir, 'sample'), { recursive: true });
  writeFileSync(join(outDir, '.nojekyll'), '');
  const entry = pluginEntry(base || PLACEHOLDER, opts);
  writeFileSync(join(outDir, 'chimerafx.json'), JSON.stringify(entry, null, 2) + '\n');
  return written.sort();
}

function parseArgs(argv) {
  const opts = { out: join(ROOT, 'dist', 'web'), build: true, base: null, name: null, size: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = resolve(argv[++i]);
    else if (a === '--name') opts.name = argv[++i];
    else if (a === '--size') {
      const m = /^(\d+)x(\d+)$/i.exec(argv[++i] || '');
      if (!m) throw new Error('--size wants <width>x<height>, e.g. 1080x760');
      opts.size = { w: +m[1], h: +m[2] };
    } else if (a === '--no-build') opts.build = false;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (!a.startsWith('--') && !opts.base) opts.base = a;
    else throw new Error('Unknown option ' + a);
  }
  return opts;
}

if (isMainModule(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\n?/, '').replace(/^ \* ?/gm, ''));
      process.exit(0);
    }
    if (opts.base) opts.base = normalizeBase(opts.base);
    if (opts.build) { buildEngine(); buildUI(); }
    const files = writeWebFolder(opts.out, opts.base, opts);
    const entry = pluginEntry(opts.base || PLACEHOLDER, opts);
    console.log('ChimeraFX for Photopea: ' + relative(process.cwd(), opts.out) + '/ (' + files.length + ' files)');
    console.log('  Host this folder at ' + (opts.base || 'an HTTPS address (GitHub Pages works)') + ', then add ChimeraFX to Photopea:');
    console.log('\n1) Bookmark this link (opens Photopea with ChimeraFX in its plugin bar):\n\n' + photopeaUrl(entry));
    console.log('\n2) Or drop chimerafx.json onto Photopea, or upload it under Window › Plugins › Add Plugin:\n\n' + JSON.stringify(entry, null, 2));
    console.log('\n3) Or open photopea.html from the hosted folder: it shows the same link.');
    if (!opts.base) console.log('\nNo base URL given: the links above use a placeholder. Run again with the address, e.g.\n  npm run photopea -- https://<you>.github.io/<repo>/');
    else if (opts.base.startsWith('http:') && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(opts.base)) {
      console.log('\nnote: photopea.com runs on HTTPS; browsers block an http:// plugin page inside it. Host the folder on HTTPS.');
    }
  } catch (e) {
    console.error('photopea: ' + e.message);
    process.exit(1);
  }
}
