// Reads one file for the scanner, safely: never follows a link, never opens a FIFO or device (O_NONBLOCK + isFile),
// reads at most limits.maxRead (a bigger file is hashed in pieces and only its start goes to the rules), and checks
// the file didn't change while being read. Runs inside the scan worker (lib/scan/worker.js).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const E = require('./engine.js');
const { typeOf } = require('./filetype.js');

// small files are cheap to check whatever they are; above this, a "smart" scan reads only what is worth it
const SMALL = 256 << 10;
// what is worth reading in a "smart" scan (Downloads, quick, full): programs, scripts, archives, installers
const worthIt = (t) => !!(t.executable || t.archive || t.type === 'script' || t.type === 'applescript' || t.type === 'java-class');

// One read buffer, reused: the worker scans one file at a time and nothing it returns points into the buffer
// (findings are strings), so memory stays flat instead of growing by a file's size for every file.
let POOL = Buffer.alloc(0);
function readAt(fd, len, pos, pooled) {
  if (pooled && POOL.length < len) POOL = Buffer.allocUnsafe(Math.max(len, 1 << 20));
  const b = pooled ? POOL.subarray(0, len) : Buffer.alloc(len); let got = 0;
  while (got < len) { const n = fs.readSync(fd, b, got, len - got, pos + got); if (!n) break; got += n; }
  return got < len ? b.subarray(0, got) : b;
}

// opts: { ctx (engine context), smart, limits, afterRead?() (tests) }
function readAndScan(file, opts) {
  const lim = { ...E.LIMITS, ...(opts.limits || {}) };
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (e) { return e.code === 'ELOOP' ? { path: file, skipped: 'a link (not followed)' } : { path: file, error: e.code === 'EACCES' || e.code === 'EPERM' ? 'no permission to read it' : e.code || e.message }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { path: file, skipped: 'not a regular file' };
    const name = path.basename(file), head = readAt(fd, Math.min(st.size, 4096), 0);
    const tail = st.size >= 512 ? readAt(fd, 512, st.size - 512) : null;
    const t = typeOf(head, { name, tail });
    if (opts.smart && !worthIt(t) && st.size > SMALL) return { path: file, skipped: 'not a program, script or archive', type: t.type, size: st.size };
    let buf, meta = { name, size: st.size };
    if (st.size <= lim.maxRead) buf = readAt(fd, st.size, 0, true);
    else {
      const h = crypto.createHash('sha256'), chunk = 1 << 20;
      for (let pos = 0; pos < st.size; pos += chunk) h.update(readAt(fd, Math.min(chunk, st.size - pos), pos, true));
      meta.sha256 = h.digest('hex'); buf = readAt(fd, Math.min(st.size, lim.maxRules), 0, true);
    }
    if (opts.afterRead) opts.afterRead(file);
    const st2 = fs.fstatSync(fd); let now = null; try { now = fs.lstatSync(file); } catch {}
    const changed = st2.size !== st.size || st2.mtimeMs !== st.mtimeMs || !now || now.ino !== st.ino || now.dev !== st.dev;
    const r = E.scanBuffer(buf, meta, { ...opts.ctx, limits: lim });
    return { path: file, ...r, mode: st.mode & 0o7777, uid: st.uid, dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, changed: changed || undefined, partial: st.size > lim.maxRead || undefined };
  } catch (e) { return { path: file, error: e.message }; }
  finally { fs.closeSync(fd); }
}

module.exports = { readAndScan, worthIt };
