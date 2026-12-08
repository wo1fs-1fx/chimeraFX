/*
 * The macOS a Mac program is built for, read from the program itself (its LC_BUILD_VERSION, or
 * LC_VERSION_MIN_MACOSX in older ones), for each architecture of a thin or universal (fat) Mach-O:
 * the oldest version it is made to run on. macOS doesn't refuse a program built for a newer
 * version, but nothing then makes sure it works there. npm run release checks with it that no
 * program in the release is built for a newer macOS than ChimeraFX supports (scripts/release.mjs),
 * as ChimeraFX Studio.app's Apple silicon part was in 0.2.7 and 0.2.9 (macOS 26.5).
 */

const LC_VERSION_MIN_MACOSX = 0x24, LC_BUILD_VERSION = 0x32, PLATFORM_MACOS = 1;
const CPU = { 0x01000007: 'x86_64', 0x0100000c: 'arm64', 7: 'i386', 12: 'arm' };

/** 'X.Y' or 'X.Y.Z' from a version packed as xxxx.yy.zz in nibbles (Mach-O's encoding). */
export function unpackVersion(v) {
  const major = v >>> 16, minor = (v >>> 8) & 0xff, patch = v & 0xff;
  return patch ? `${major}.${minor}.${patch}` : `${major}.${minor}`;
}

/** Compares two 'X.Y[.Z]' versions: negative when a is older than b, 0 when equal, else positive. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** The thin Mach-O in buf[off, end): { arch, minos } (minos null when it names no macOS), or null when it isn't one. */
function thin(buf, off, end) {
  if (off + 28 > end) return null;
  const magic = buf.readUInt32LE(off);
  const is64 = magic === 0xfeedfacf;
  if (!is64 && magic !== 0xfeedface) return null;
  const cputype = buf.readUInt32LE(off + 4), ncmds = buf.readUInt32LE(off + 16);
  let p = off + (is64 ? 32 : 28), minos = null;
  for (let i = 0; i < ncmds && p + 16 <= end; i++) {
    const cmd = buf.readUInt32LE(p), size = buf.readUInt32LE(p + 4);
    if (cmd === LC_BUILD_VERSION && buf.readUInt32LE(p + 8) === PLATFORM_MACOS) minos = unpackVersion(buf.readUInt32LE(p + 12));
    else if (cmd === LC_VERSION_MIN_MACOSX) minos = unpackVersion(buf.readUInt32LE(p + 8));
    if (size < 8) break;
    p += size;
  }
  return { arch: CPU[cputype] || 'cputype ' + cputype, minos };
}

/** Each architecture of a Mach-O file's bytes with its minimum macOS: [{ arch, minos }], [] when it isn't a Mach-O. */
export function machoMinOS(buf) {
  if (!buf || buf.length < 8) return [];
  const fat = buf.readUInt32BE(0);
  if (fat === 0xcafebabe || fat === 0xcafebabf) {
    // A Java class file starts with 0xcafebabe too, followed by its version (45 and up) where a
    // universal binary has its count of architectures.
    const n = buf.readUInt32BE(4), wide = fat === 0xcafebabf, step = wide ? 32 : 20;
    if (n === 0 || n > 16 || 8 + n * step > buf.length) return [];
    const out = [];
    for (let i = 0; i < n; i++) {
      const e = 8 + i * step;
      const off = wide ? Number(buf.readBigUInt64BE(e + 8)) : buf.readUInt32BE(e + 8);
      const size = wide ? Number(buf.readBigUInt64BE(e + 16)) : buf.readUInt32BE(e + 12);
      if (off + size > buf.length) return [];
      const t = thin(buf, off, off + size);
      if (t) out.push(t);
    }
    return out;
  }
  const t = thin(buf, 0, buf.length);
  return t ? [t] : [];
}

/** Whether the first bytes of a file are a Mach-O's (thin or universal). */
export function looksLikeMachO(head) {
  if (!head || head.length < 4) return false;
  const le = head.readUInt32LE(0), be = head.readUInt32BE(0);
  return le === 0xfeedfacf || le === 0xfeedface || be === 0xcafebabe || be === 0xcafebabf;
}
