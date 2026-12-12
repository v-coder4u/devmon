// Reading zip, gzip, tar, cpio and xar (.pkg) archives in memory, with hard limits, so a scan can look inside without trusting them.
// Nothing is written to disk and nothing is run. A member is never bigger than limits.maxMember, all members together
// never more than limits.maxTotal, and a member whose size is out of line with its compressed size (limits.maxRatio)
// is treated as a decompression bomb. Problems are returned, never thrown: a broken archive is a finding, not a crash.
'use strict';
const zlib = require('zlib');

// a member that climbs out of the folder it is unpacked into ("zip slip"). Absolute names are not counted: unpackers
// strip the leading /, and build tools (Maven -sources.jar files) store them harmlessly.
const escapes = (name) => name.split(/[\\/]/).includes('..');

const tooLarge = (e) => e.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError;
// output hit the limit: a bomb if even that much is out of line with the input, else just big
const overLimit = (max, inLen, lim) => (inLen && max / inLen > lim.maxRatio ? 'decompression bomb' : 'too big to unpack');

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
    if (csize && usize / csize > lim.maxRatio && usize > 1 << 20) { out.problems.push(`${name}: decompression bomb (${usize} bytes from ${csize})`); continue; }
    if (usize > lim.maxMember) { out.problems.push(`${name}: too big to unpack (${usize} bytes)`); continue; }
    let data;
    try {
      if (method === 0) data = raw;
      else if (method === 8) data = inflate(zlib.inflateRawSync, raw, Math.min(lim.maxMember, lim.maxTotal - total));
      else { out.problems.push(`${name}: compression method ${method} not supported`); continue; }
    } catch (e) {
      out.problems.push(`${name}: ${tooLarge(e) ? overLimit(Math.min(lim.maxMember, lim.maxTotal - total), csize, lim) : 'damaged data'}`);
      // the work was done even though it failed: count it, so many such members can't make the scan unpack forever
      if (tooLarge(e)) { total += Math.min(lim.maxMember, lim.maxTotal - total); if (total >= lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; } }
      continue;
    }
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

// cpio: odc (070707, octal) and newc (070701/070702, hex); macOS packages use odc
function uncpio(buf, lim, out) {
  let p = 0, total = 0;
  while (p + 6 <= buf.length) {
    const magic = buf.toString('latin1', p, p + 6);
    let mode, nsize, fsize, hlen, pad;
    if (magic === '070707') {
      if (p + 76 > buf.length) break;
      const f = (a, n) => parseInt(buf.toString('latin1', p + a, p + a + n), 8);
      mode = f(18, 6); nsize = f(59, 6); fsize = f(65, 11); hlen = 76; pad = 1;
    } else if (magic === '070701' || magic === '070702') {
      if (p + 110 > buf.length) break;
      const f = (i) => parseInt(buf.toString('latin1', p + 6 + i * 8, p + 14 + i * 8), 16);
      mode = f(1); fsize = f(6); nsize = f(11); hlen = 110; pad = 4;
    } else { out.problems.push('cpio header is damaged'); return; }
    if (![mode, nsize, fsize].every(Number.isFinite)) { out.problems.push('cpio header is damaged'); return; }
    const up = (n) => Math.ceil(n / pad) * pad;
    const nameEnd = p + hlen + nsize, name = buf.toString('utf8', p + hlen, Math.max(p + hlen, nameEnd - 1));
    const dataStart = pad === 4 ? up(nameEnd) : nameEnd, dataEnd = dataStart + fsize;
    if (dataEnd > buf.length) { out.problems.push(`${name}: data runs past the end of the file`); return; }
    p = pad === 4 ? up(dataEnd) : dataEnd;
    if (name === 'TRAILER!!!') return;
    if (escapes(name)) out.escapes.push(name);
    const kind = mode & 0o170000;
    if (kind === 0o120000) { out.links.push({ name, target: buf.toString('utf8', dataStart, dataEnd).slice(0, 1024) }); continue; }
    if (kind !== 0o100000) continue;
    if (out.members.length >= lim.maxMembers) { out.problems.push(`more than ${lim.maxMembers} members: the rest were not looked at`); return; }
    if (fsize > lim.maxMember) { out.problems.push(`${name}: too big to unpack (${fsize} bytes)`); continue; }
    total += fsize;
    if (total > lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; }
    out.members.push({ name, data: buf.subarray(dataStart, dataEnd) });
  }
  out.problems.push('cpio ends without its trailer');
}

// xar (.pkg, .xip): a header, a zlib-compressed XML table of contents, then the files' data
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function unxar(buf, lim, out) {
  if (buf.length < 28) { out.problems.push('xar header is cut short'); return; }
  const hsize = buf.readUInt16BE(4), tocLen = Number(buf.readBigUInt64BE(8)), tocRaw = Number(buf.readBigUInt64BE(16));
  if (hsize < 28 || hsize + tocLen > buf.length || tocRaw > 16 << 20) { out.problems.push('xar header is damaged'); return; }
  let toc;
  try { toc = zlib.inflateSync(buf.subarray(hsize, hsize + tocLen), { maxOutputLength: 16 << 20 }).toString('utf8'); } catch { out.problems.push('xar table of contents is damaged'); return; }
  const heap = hsize + tocLen; let total = 0;
  const stack = [], els = [];
  const re = /<(\/?)([\w-]+)([^>]*?)(\/?)>|([^<]+)/g; let m;
  while ((m = re.exec(toc))) {
    if (m[5] !== undefined) {
      const cur = stack.at(-1), el = els.at(-1); if (!cur) continue;
      const v = unxml(m[5].trim());
      if (el === 'name' && els.at(-2) === 'file') cur.name = v;
      else if (el === 'type' && els.at(-2) === 'file') cur.type = v;
      else if (['offset', 'length', 'size'].includes(el) && els.at(-2) === 'data') cur[el] = Number(v);
      continue;
    }
    const [, close, tag, attrs, self] = m;
    if (close) {
      els.pop();
      if (tag !== 'file') continue;
      const f = stack.pop(); const full = [...stack.map((s) => s.name), f.name].join('/');
      if (f.type !== 'file' || f.offset === undefined) continue;
      if (escapes(full)) out.escapes.push(full);
      if (out.members.length >= lim.maxMembers) { out.problems.push(`more than ${lim.maxMembers} members: the rest were not looked at`); return; }
      const start = heap + f.offset, end = start + (f.length || 0);
      if (!Number.isFinite(start) || end > buf.length || f.offset < 0) { out.problems.push(`${full}: data runs past the end of the file`); continue; }
      if (f.length && f.size / f.length > lim.maxRatio && f.size > 1 << 20) { out.problems.push(`${full}: decompression bomb (${f.size} bytes from ${f.length})`); continue; }
      if (f.size > lim.maxMember) { out.problems.push(`${full}: too big to unpack (${f.size} bytes)`); continue; }
      let data = buf.subarray(start, end);
      if (/gzip|zlib/.test(f.encoding || '')) {
        try { data = zlib.inflateSync(data, { maxOutputLength: Math.max(1, Math.min(lim.maxMember, lim.maxTotal - total)) }); }
        catch (e) {
          out.problems.push(`${full}: ${tooLarge(e) ? overLimit(Math.min(lim.maxMember, lim.maxTotal - total), data.length, lim) : 'damaged data'}`);
          if (tooLarge(e)) { total += Math.min(lim.maxMember, lim.maxTotal - total); if (total >= lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; } }
          continue;
        }
      } else if (f.encoding && !/octet-stream/.test(f.encoding)) { out.problems.push(`${full}: ${f.encoding} is not unpacked`); continue; }
      total += data.length;
      if (total > lim.maxTotal) { out.problems.push('archive too big to unpack in full'); return; }
      out.members.push({ name: full, data });
      continue;
    }
    if (tag === 'file') stack.push({ name: '' });
    if (tag === 'encoding' && stack.length) { const st = /style="([^"]*)"/.exec(attrs); stack.at(-1).encoding = st ? st[1] : ''; }
    if (!self) els.push(tag);
  }
  if (stack.length) out.problems.push('xar table of contents is cut short');
}

// type: 'zip' | 'gzip' | 'tar' | 'cpio' | 'xar'; limits: { maxMember, maxTotal, maxRatio, maxMembers }
function unpack(type, buf, limits) {
  const out = result();
  try {
    if (type === 'zip') unzip(buf, limits, out);
    else if (type === 'tar') untar(buf, limits, out);
    else if (type === 'cpio') uncpio(buf, limits, out);
    else if (type === 'xar') unxar(buf, limits, out);
    else if (type === 'gzip') {
      let data;
      try { data = inflate(zlib.gunzipSync, buf, Math.min(limits.maxMember, limits.maxTotal)); }
      catch (e) { out.problems.push(tooLarge(e) ? overLimit(Math.min(limits.maxMember, limits.maxTotal), buf.length, limits) : 'damaged gzip data'); return out; }
      if (buf.length && data.length / buf.length > limits.maxRatio && data.length > 1 << 20) { out.problems.push('decompression bomb (unpacks to over 100× its size)'); return out; }
      out.members.push({ name: '(gzip contents)', data });
    } else out.problems.push(`${type} archives are not unpacked`);
  } catch (e) { out.problems.push(`archive could not be read: ${e.message}`); }
  return out;
}

module.exports = { unpack };
