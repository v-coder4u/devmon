// What a file is, from its first bytes (and for a disk image, its last 512), never from its name alone.
// The name only helps for scripts with no #! line (a .command file still runs in Terminal when opened).
'use strict';

const SCRIPT_EXT = /\.(command|sh|bash|zsh|csh|ksh|tool|py|pl|rb|js|mjs|cjs|ps1|scpt|applescript|php)$/i;
const be32 = (b, o) => (b.length >= o + 4 ? b.readUInt32BE(o) : -1);
const starts = (b, ...bytes) => bytes.every((x, i) => b[i] === x);

function machoArch(b, swap) {
  if (b.length < 8) return null;
  const cpu = swap ? b.readUInt32LE(4) : b.readUInt32BE(4);
  return { 7: 'i386', 0x01000007: 'x86_64', 12: 'arm', 0x0100000c: 'arm64', 18: 'ppc' }[cpu] || null;
}

// head: the first bytes (4 KB is plenty); opts: { name, tail } where tail is the last 512 bytes of the file
function typeOf(head, opts = {}) {
  const b = head, name = String(opts.name || '');
  if (!b.length) return { type: 'empty' };
  const m = be32(b, 0);
  if (m === 0xfeedface || m === 0xfeedfacf) return { type: 'macho', executable: true, arch: machoArch(b, false) };
  if (m === 0xcefaedfe || m === 0xcffaedfe) return { type: 'macho', executable: true, arch: machoArch(b, true) };
  if (m === 0xcafebabe || m === 0xcafebabf) {
    // Java class files start the same way; there the next word is the class version (45+), in a fat binary the arch count
    const n = be32(b, 4);
    return n > 0 && n < 45 ? { type: 'macho-fat', executable: true, archs: n } : { type: 'java-class' };
  }
  if (starts(b, 0x7f, 0x45, 0x4c, 0x46)) return { type: 'elf', executable: true, bits: b[4] === 2 ? 64 : 32 };
  if (starts(b, 0x23, 0x21)) { // #!
    const line = b.subarray(2, Math.min(b.length, 200)).toString('latin1').split('\n')[0].trim();
    const parts = line.split(/\s+/), prog = parts[0].split('/').pop();
    return { type: 'script', executable: true, interpreter: prog === 'env' ? (parts.find((p, i) => i > 0 && !p.startsWith('-')) || 'env') : prog };
  }
  if (starts(b, 0x50, 0x4b, 0x03, 0x04) || starts(b, 0x50, 0x4b, 0x05, 0x06)) return { type: 'zip', archive: true };
  if (starts(b, 0x1f, 0x8b)) return { type: 'gzip', archive: true };
  if (b.length > 262 && b.toString('latin1', 257, 262) === 'ustar') return { type: 'tar', archive: true };
  if (/^07070[127]$/.test(b.toString('latin1', 0, 6))) return { type: 'cpio', archive: true };
  if (b.toString('latin1', 0, 4) === 'xar!') return { type: 'xar', archive: true, installer: true }; // .pkg
  if (b.toString('latin1', 0, 3) === 'BZh') return { type: 'bzip2', archive: true };
  if (starts(b, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) return { type: 'xz', archive: true };
  if (starts(b, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return { type: '7z', archive: true };
  if (b.toString('latin1', 0, 7) === 'FasdUAS') return { type: 'applescript', executable: true };
  if (b.toString('latin1', 0, 8) === 'bplist00') return { type: 'plist' };
  if (b.toString('latin1', 0, 5) === '%PDF-') return { type: 'pdf' };
  if (opts.tail && opts.tail.length >= 512 && opts.tail.toString('latin1', opts.tail.length - 512, opts.tail.length - 508) === 'koly') return { type: 'dmg', archive: true };
  // text: no NUL bytes and mostly printable
  const n = Math.min(b.length, 4096); let odd = 0;
  for (let i = 0; i < n; i++) { const c = b[i]; if (c === 0) { odd = n; break; } if (c < 9 || (c > 13 && c < 32)) odd++; }
  if (odd / n < 0.05) {
    if (SCRIPT_EXT.test(name)) return { type: 'script', executable: /\.(command|tool)$/i.test(name), interpreter: null };
    if (/^\s*<\?xml[^>]*>\s*(<!DOCTYPE plist|<plist)/.test(b.toString('latin1', 0, 300))) return { type: 'plist' };
    return { type: 'text' };
  }
  return { type: 'data' };
}

module.exports = { typeOf, SCRIPT_EXT };
