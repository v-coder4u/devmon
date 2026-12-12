// Reading zip, gzip and tar archives in memory, with hard limits, so a scan can look inside without trusting them.
// Nothing is written to disk and nothing is run. A member is never bigger than limits.maxMember, all members together
// never more than limits.maxTotal, and a member whose size is out of line with its compressed size (limits.maxRatio)
// is treated as a decompression bomb. Problems are returned, never thrown: a broken archive is a finding, not a crash.
'use strict';
const zlib = require('zlib');

const escapes = (name) => name.startsWith('/') || /^[A-Za-z]:[\\/]/.test(name) || name.split(/[\\/]/).includes('..');

function result() { return { members: [], problems: [], escapes: [], links: [], encrypted: [] }; }

function inflate(fn, data, max) {
  // maxOutputLength makes zlib stop (and throw) at the limit instead of filling memory
  return fn(data, { maxOutputLength: Math.max(1, max) });
}

function unzip(buf, lim, out) {
  const from = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= from; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) { out.problems.push('not a complete zip (no central directory)'); return; }
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff + cdSize > buf.length) { out.problems.push('zip central directory points outside the file'); return; }
  let p = cdOff, total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) { out.problems.push('zip central directory is damaged'); return; }
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), attr = buf.readUInt32LE(p + 38), loff = buf.readUInt32LE(p + 42);
    const madeBy = buf.readUInt16LE(p + 4) >> 8;
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (escapes(name)) out.escapes.push(name);
    if (flags & 1) { out.encrypted.push(name); continue; }
    if (out.members.length >= lim.maxMembers) { out.problems.push(`more than ${lim.maxMembers} members: the rest were not looked at`); return; }
    if (loff + 30 > buf.length || buf.readUInt32LE(loff) !== 0x04034b50) { out.problems.push(`${name}: damaged entry`); continue; }
    const start = loff + 30 + buf.readUInt16LE(loff + 26) + buf.readUInt16LE(loff + 28);
    if (start + csize > buf.length) { out.problems.push(`${name}: data runs past the end of the file`); continue; }
    const raw = buf.subarray(start, start + csize);
    const isLink = madeBy === 3 && ((attr >>> 16) & 0o170000) === 0o120000;
    if (usize > lim.maxMember || (csize && usize / csize > lim.maxRatio && usize > 1 << 20)) { out.problems.push(`${name}: decompression bomb or too big to unpack (${usize} bytes from ${csize})`); continue; }
    let data;
    try {
      if (method === 0) data = raw;
      else if (method === 8) data = inflate(zlib.inflateRawSync, raw, Math.min(lim.maxMember, lim.maxTotal - total));
      else { out.problems.push(`${name}: compression method ${method} not supported`); continue; }
    } catch (e) { out.problems.push(`${name}: ${e.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError ? 'decompression bomb or too big to unpack' : 'damaged data'}`); continue; }
    if (data.length !== usize) out.problems.push(`${name}: size doesn't match the directory (${data.length} vs ${usize})`);
    total += data.length;
    if (total > lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; }
    if (isLink) { out.links.push({ name, target: data.toString('utf8').slice(0, 1024) }); continue; }
    out.members.push({ name, data });
  }
}

function untar(buf, lim, out) {
  let p = 0, total = 0, longName = null, paxPath = null;
  while (p + 512 <= buf.length) {
    const h = buf.subarray(p, p + 512);
    if (h.every((b) => b === 0)) return;
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    const stored = parseInt(h.toString('latin1', 148, 156).replace(/[^0-7]/g, ''), 8);
    if (stored !== sum) { out.problems.push('tar header checksum is wrong (damaged or not a tar)'); return; }
    if (h[124] & 0x80) { out.problems.push('tar member sizes over 8 GB are not supported'); return; }
    const size = parseInt(h.toString('latin1', 124, 136).replace(/[^0-7]/g, '') || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const str = (a, b) => { const s = h.toString('utf8', a, b); const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); };
    const prefix = h.toString('latin1', 257, 262) === 'ustar' ? str(345, 500) : '';
    let name = longName || paxPath || (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    const dataStart = p + 512, dataEnd = dataStart + size;
    if (dataEnd > buf.length) { out.problems.push(`${name}: data runs past the end of the file`); return; }
    p = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = buf.toString('utf8', dataStart, dataEnd).replace(/\0+$/, ''); continue; }
    if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(buf.toString('utf8', dataStart, dataEnd)); paxPath = m ? m[1] : null; continue; }
    if (type === 'g') continue;
    longName = null; paxPath = null;
    if (escapes(name)) out.escapes.push(name);
    if (type === '1' || type === '2') { out.links.push({ name, target: str(157, 257) }); continue; }
    if (type !== '0' && type !== '7') continue; // directories, devices, fifos
    if (out.members.length >= lim.maxMembers) { out.problems.push(`more than ${lim.maxMembers} members: the rest were not looked at`); return; }
    if (size > lim.maxMember) { out.problems.push(`${name}: too big to unpack (${size} bytes)`); continue; }
    total += size;
    if (total > lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; }
    out.members.push({ name, data: buf.subarray(dataStart, dataEnd) });
  }
  if (p < buf.length) out.problems.push('tar ends in the middle of a header');
}

// type: 'zip' | 'gzip' | 'tar'; limits: { maxMember, maxTotal, maxRatio, maxMembers }
function unpack(type, buf, limits) {
  const out = result();
  try {
    if (type === 'zip') unzip(buf, limits, out);
    else if (type === 'tar') untar(buf, limits, out);
    else if (type === 'gzip') {
      let data;
      try { data = inflate(zlib.gunzipSync, buf, Math.min(limits.maxMember, limits.maxTotal)); }
      catch (e) { out.problems.push(e.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError ? 'decompression bomb or too big to unpack' : 'damaged gzip data'); return out; }
      if (buf.length && data.length / buf.length > limits.maxRatio && data.length > 1 << 20) { out.problems.push('decompression bomb (unpacks to over 100× its size)'); return out; }
      out.members.push({ name: '(gzip contents)', data });
    } else out.problems.push(`${type} archives are not unpacked`);
  } catch (e) { out.problems.push(`archive could not be read: ${e.message}`); }
  return out;
}

module.exports = { unpack };
