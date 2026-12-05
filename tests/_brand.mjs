// Where the pre-rename name (GFXr) may still appear in the product, and why. Used by
// tests/brand.test.mjs (repo guard) and tests/ui-static.test.mjs (no-old-names check).
//
// Two kinds of exception, nothing else:
//  - FROZEN identifiers, persisted since 0.1.0. They hold the user's data and old
//    documents, so renaming one loses data silently (docs/PHOTOSHOP.md, "Frozen
//    identifiers").
//  - Legacy forms that are still READ (never written): old layer names, look formats,
//    look file extensions, and outputs the build deletes.
import { readdirSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** { files: project-relative path pattern, token: what may stay, why } */
export const LEGACY_ALLOWED = [
  // --- FROZEN identifiers -------------------------------------------------------------
  { files: /^photoshop\/manifest\.json$/, token: /"app\.gfxr\.photoshop"/g, why: 'manifest id: Creative Cloud identity and the data folder' },
  { files: /^photoshop\/(manifest\.json|main\.js)$/, token: /\bgfxrPanel\b/g, why: 'panel entrypoint id (Photoshop keeps the panel layout under it)' },
  { files: /^photoshop\/lib\/store\.js$/, token: /'gfxr-store(\.json|\.tmp\.json|\.damaged-)'/g, why: 'store file names in the data folder' },
  { files: /^photoshop\/main\.js$/, token: /'gfxr\.(pluginSettings|recentLooks|lastLook)'/g, why: 'plugin store keys' },
  { files: /^ui\/src\/10-host\.js$/, token: /'gfxr\.(userLooks|settings|session|mock\.)'/g, why: 'Studio storage keys and the mock store prefix' },
  { files: /^photoshop\/lib\/psio\.js$/, token: /'http:\/\/ns\.gfxr\.app\/1\.0\/'|XMP_PREFIX = 'gfxr'|<!--GFXR:/g, why: 'XMP namespace, prefix and fallback marker of the look records in documents' },
  { files: /^ui\/README\.md$/, token: /`gfxr\.(userLooks|settings|session)`/g, why: 'documents the frozen storage keys' },
  { files: /^craft\/bridge\.mjs$/, token: /'gfxr\.(settings|session)'/g, why: 'the Studio\'s frozen storage keys, which the Craft bridge serves (its settings and the last session\'s look)' },
  // --- Legacy forms that are still read -----------------------------------------------
  { files: /^photoshop\/lib\/psio\.js$/, token: /\['GFXr · '\]/g, why: 'LEGACY_LAYER_PREFIXES: layers named by 0.1.x re-edit and rename' },
  { files: /^engine\/src\/core\/95-look\.js$/, token: /\['gfxr\.look'\]/g, why: 'LEGACY_FORMATS: old look files import' },
  { files: /^engine\/src\/core\/95-look\.js$/, token: /\['\.gfxrlook'\]/g, why: 'LEGACY_FILE_EXTS: old look files open' },
  { files: /^scripts\/build\.mjs$/, token: /\/\^gfxr-|\/\^GFXr-/g, why: 'stale pre-rename build outputs the build deletes' },
  { files: /^photoshop\/main\.js$/, token: /\(formerly GFXr\)/g, why: 'About text' },
];

/** `line` of project file `rel` with every allowed token removed. */
export function stripAllowed(rel, line) {
  let out = line;
  for (const a of LEGACY_ALLOWED) if (a.files.test(rel)) out = out.replace(a.token, '');
  return out;
}

const TEXT = new Set(['.js', '.mjs', '.cjs', '.html', '.css', '.json', '.md']);

/** Text files under the given project folders. */
export function scanFiles(dirs) {
  const out = [];
  (function walk(list) {
    for (const p of list) {
      if (statSync(p).isDirectory()) walk(readdirSync(p).map((f) => join(p, f)));
      else if (TEXT.has(extname(p))) out.push(p);
    }
  })(dirs.map((d) => join(ROOT, d)));
  return out;
}
