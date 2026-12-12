// Builders for scan tests: archives and executables made in memory, so no real malware or binary blobs live in the repo.
// The EICAR test string is assembled at run time, so the repo itself never contains the whole thing.
const zlib = require('zlib');

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-' + 'TEST-FILE!$H+H*';

// a zip: entries [{ name, data, store? }]; method 8 (deflate) unless store
function zip(entries) {
  const locals = [], centrals = []; let off = 0;
  for (const e of entries) {
    const data = Buffer.from(e.data), body = e.store ? data : zlib.deflateRawSync(data), name = Buffer.from(e.name);
    const usize = e.fakeSize ?? data.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.encrypted ? 1 : 0, 6); lh.writeUInt16LE(e.store ? 0 : 8, 8);
    lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.encrypted ? 1 : 0, 8); ch.writeUInt16LE(e.store ? 0 : 8, 10);
    ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(e.symlink ? (0o120777 << 16) >>> 0 : 0, 38); ch.writeUInt32LE(off, 42);
    ch.writeUInt16LE(e.symlink ? 3 << 8 : 0, 4);
    locals.push(lh, name, body); centrals.push(ch, name); off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

// a ustar tar: entries [{ name, data, type? ('0' file, '2' symlink, '5' dir), link? }]
function tar(entries) {
  const out = [];
  for (const e of entries) {
    const data = Buffer.from(e.data || ''), h = Buffer.alloc(512);
    h.write(e.name, 0, 100); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write(e.type || '0', 156); if (e.link) h.write(e.link, 157, 100); h.write('ustar\0', 257); h.write('00', 263);
    h.write('        ', 148); let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    out.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

const machO = (extra = '') => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]), Buffer.alloc(24), Buffer.from(extra)]); // 64-bit arm64
const elf = (extra = '') => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(57), Buffer.from(extra)]);

module.exports = { EICAR, zip, tar, machO, elf };

// an odc cpio archive (what macOS packages use inside Scripts and Payload)
function cpio(entries) {
  const out = [], o = (n, w) => n.toString(8).padStart(w, '0');
  for (const e of [...entries, { name: 'TRAILER!!!', data: '' }]) {
    const name = Buffer.from(e.name + '\0'), data = Buffer.from(e.data || '');
    const mode = e.name === 'TRAILER!!!' ? 0 : e.link ? 0o120777 : e.dir ? 0o40755 : 0o100755;
    const body = e.link ? Buffer.from(e.link) : data;
    out.push(Buffer.from('070707' + o(0, 6) + o(0, 6) + o(mode, 6) + o(0, 6) + o(0, 6) + o(1, 6) + o(0, 6) + o(0, 11) + o(name.length, 6) + o(body.length, 11)), name, body);
  }
  return Buffer.concat(out);
}

// a xar archive (a .pkg): files [{ path: 'Scripts', data, gzip? }]; nested paths become nested <file> elements
function xar(files) {
  const heap = [], parts = []; let off = 0;
  const tree = {};
  for (const f of files) { let node = tree; const segs = f.path.split('/'); segs.slice(0, -1).forEach((s) => { node[s] = node[s] || {}; node = node[s]; }); node[segs.at(-1)] = f; }
  let id = 1;
  const emit = (node) => Object.entries(node).map(([name, v]) => {
    if (v.path === undefined) return `<file id="${id++}"><name>${name}</name><type>directory</type>${emit(v)}</file>`;
    const raw = Buffer.from(v.data), stored = v.gzip ? zlib.deflateSync(raw) : raw; heap.push(stored);
    const x = `<file id="${id++}"><name>${name}</name><type>file</type><data><offset>${off}</offset><length>${stored.length}</length><size>${raw.length}</size><encoding style="${v.gzip ? 'application/x-gzip' : 'application/octet-stream'}"/></data></file>`;
    off += stored.length; return x;
  }).join('');
  const toc = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><xar><toc>${emit(tree)}</toc></xar>`), z = zlib.deflateSync(toc);
  const h = Buffer.alloc(28); h.write('xar!', 0); h.writeUInt16BE(28, 4); h.writeUInt16BE(1, 6); h.writeBigUInt64BE(BigInt(z.length), 8); h.writeBigUInt64BE(BigInt(toc.length), 16); h.writeUInt32BE(0, 24);
  parts.push(h, z, ...heap);
  return Buffer.concat(parts);
}
module.exports.cpio = cpio;
module.exports.xar = xar;
