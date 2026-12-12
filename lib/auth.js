// Who may talk to DevMon. Its port is reachable by every account on the computer, so every request but the page
// shell carries proof that it comes from you: a request signed with the token (CLI, menu bar), signed with the
// hook key (the agent hooks, three routes only), the raw token (curl), or a browser session (server.js). Signed answers carry a
// proof back, so a client knows it reached DevMon and not something else holding the port.
// See docs/superpowers/specs/2026-12-12-local-token-design.md.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WINDOW = 120_000; // a signature is good for 2 minutes either side (clock skew, slow starts)
const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest('hex');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// read a key file without following a link; null if it is missing
function readKey(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`${file} can't be read safely (${e.code})`); }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a file`);
    if (st.mode & 0o077) fs.fchmodSync(fd, 0o600);
    const v = fs.readFileSync(fd, 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(v) ? v : null;
  } finally { fs.closeSync(fd); }
}
function writeKey(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, value + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

// the token (made once, kept across restarts) and the hook key derived from it
function ensureKeys(stateDir) {
  const tf = path.join(stateDir, 'token'), hf = path.join(stateDir, 'hook-key');
  let token = readKey(tf), created = false;
  if (!token) { token = crypto.randomBytes(32).toString('hex'); writeKey(tf, token); created = true; }
  const hookKey = hmac(token, 'hook');
  if (readKey(hf) !== hookKey) writeKey(hf, hookKey);
  // a new key signs every browser out too: sessions made under the old one don't carry over
  if (created) { try { fs.unlinkSync(path.join(stateDir, 'sessions.json')); } catch {} }
  return { token, hookKey };
}

function sign(key, method, pathQuery, now = Date.now(), nonce = crypto.randomBytes(16).toString('hex')) {
  const ts = Math.floor(now / 1000);
  return `v1.${ts}.${nonce}.${hmac(key, `${ts}.${nonce}.${method}.${pathQuery}`)}`;
}
const nonceOf = (header) => String(header || '').split('.')[2] || '';

// seen: Map nonce -> time, shared by the server; entries older than the window are dropped as it goes
function verify(key, header, method, pathQuery, now, seen) {
  const m = /^v1\.(\d{1,12})\.([0-9a-f]{16,64})\.([0-9a-f]{64})$/.exec(String(header || ''));
  if (!m) return false;
  const ts = Number(m[1]) * 1000;
  if (Math.abs(now - ts) > WINDOW) return false;
  if (!equal(m[3], hmac(key, `${m[1]}.${m[2]}.${method}.${pathQuery}`))) return false;
  for (const [n, t] of seen) { if (now - t > 2 * WINDOW) seen.delete(n); else break; } // insertion order = oldest first
  if (seen.has(m[2])) return false;
  seen.set(m[2], now);
  return true;
}

const proof = (key, nonce) => hmac(key, `proof.${nonce}`);

// a fetch() for DevMon's own clients (CLI, doctor): signs with the token and checks the proof on the way back.
// Throws 'not-devmon' when something answers without DevMon's proof.
function client(stateDir, port) {
  return async (p, init = {}) => {
    // no key, no trust: without it nothing that answers can prove it is DevMon
    const token = readKey(path.join(stateDir, 'token'));
    if (!token) { const e = new Error('no-key'); e.code = 'no-key'; throw e; }
    const method = (init.method || 'GET').toUpperCase(), headers = { ...(init.headers || {}) };
    const h = sign(token, method, p), nonce = nonceOf(h); headers['X-DevMon-Auth'] = h;
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { ...init, method, headers });
    if (!equal(r.headers.get('x-devmon-proof') || '', proof(token, nonce))) { const e = new Error('not-devmon'); e.code = r.status === 401 ? 'locked' : 'not-devmon'; e.status = r.status; throw e; }
    return r;
  };
}

module.exports = { ensureKeys, readKey, sign, verify, proof, nonceOf, equal, client, hmac, WINDOW };
