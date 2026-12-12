// The security incident log: one JSON object per line, append-only, each line carrying the SHA-256 of the line before
// (prev) and of itself (hash). An edited, removed or reordered line breaks the chain and verify() says where.
// It is tamper-evident, not tamper-proof: anything running as the user can rewrite the whole file and chain.
// Status changes (reviewed, false positive, …) are new lines that point at the incident, never edits.
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const SEVERITY = ['info', 'low', 'medium', 'high', 'critical'];
const STATUS = ['open', 'reviewed', 'false-positive', 'ignored', 'quarantined', 'restored', 'resolved'];
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const cut = (s, n) => (s == null ? undefined : String(s).slice(0, n));

function readLines(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.length);
}
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };

function lastHash(file) {
  const lines = readLines(file);
  for (let i = lines.length - 1; i >= 0; i--) { const e = parse(lines[i]); if (e?.hash) return e.hash; }
  return null;
}

function append(file, body) {
  const entry = { ...body, prev: lastHash(file) };
  entry.hash = sha(JSON.stringify({ ...entry, hash: undefined }));
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
  try {
    // a truncated last line (crash mid-write) must not glue onto the next entry
    const size = fs.fstatSync(fd).size;
    let lead = '';
    if (size) { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); if (b[0] !== 10) lead = '\n'; }
    fs.writeSync(fd, lead + JSON.stringify(entry) + '\n');
    fs.fchmodSync(fd, 0o600);
  } finally { fs.closeSync(fd); }
  // the newest hash and the count, kept apart: deleting the newest lines from the log then shows
  try { const h = headOf(file), tmp = h + '.tmp'; const prev = readHead(file); fs.writeFileSync(tmp, JSON.stringify({ hash: entry.hash, entries: (prev?.entries || 0) + 1 }), { mode: 0o600 }); fs.renameSync(tmp, h); } catch {}
  return entry;
}

// fields: category, severity, confidence, path, sha256, pid, ppid, exe, signer, rule, evidence[], recommended, action, source
function add(file, f) {
  if (!SEVERITY.includes(f.severity)) throw new Error(`unknown severity "${f.severity}"`);
  return append(file, {
    type: 'incident', id: 'inc-' + crypto.randomBytes(6).toString('hex'), at: f.at || Date.now(),
    category: cut(f.category, 40), severity: f.severity, confidence: ['low', 'medium', 'high'].includes(f.confidence) ? f.confidence : undefined,
    title: cut(f.title, 200), path: cut(f.path, 1024), sha256: /^[0-9a-f]{64}$/.test(f.sha256 || '') ? f.sha256 : undefined,
    pid: Number.isInteger(f.pid) ? f.pid : undefined, ppid: Number.isInteger(f.ppid) ? f.ppid : undefined, exe: cut(f.exe, 1024), signer: cut(f.signer, 200),
    rule: cut(f.rule, 120), evidence: Array.isArray(f.evidence) ? f.evidence.slice(0, 20).map((e) => cut(e, 300)) : undefined,
    recommended: cut(f.recommended, 300), action: cut(f.action, 120), source: cut(f.source, 40), key: cut(f.key, 200), status: 'open',
  });
}

function setStatus(file, id, status, reason) {
  if (!STATUS.includes(status)) throw new Error(`unknown status "${status}"`);
  if (!list(file).some((i) => i.id === id)) throw new Error('no such incident');
  return append(file, { type: 'status', id, at: Date.now(), status, reason: cut(reason, 300) });
}

// incidents, newest first, each with its latest status and the history of changes
function list(file) {
  const byId = new Map();
  for (const l of readLines(file)) {
    const e = parse(l); if (!e) continue;
    if (e.type === 'incident') byId.set(e.id, { ...e, history: [] });
    else if (e.type === 'status' && byId.has(e.id)) { const i = byId.get(e.id); i.status = e.status; i.reason = e.reason; i.history.push({ at: e.at, status: e.status, reason: e.reason }); }
  }
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

const headOf = (file) => file.replace(/\.jsonl$/, '') + '.head';
const readHead = (file) => { try { return JSON.parse(fs.readFileSync(headOf(file), 'utf8')); } catch { return null; } };

// ok: every entry chains to the one before. A line that isn't JSON at all is a write cut short by a crash (the next
// entry chains over it), counted as incomplete, not as tampering. truncated: the newest entries were removed.
function verify(file) {
  const lines = readLines(file); let prev = null, incomplete = 0, entries = 0; const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const e = parse(lines[i]);
    if (!e) { incomplete++; continue; }
    if (e.prev !== prev || sha(JSON.stringify({ ...e, hash: undefined })) !== e.hash) return { ok: false, entries: lines.length, brokenAt: i + 1 };
    prev = e.hash; seen.add(e.hash); entries++;
  }
  const head = readHead(file);
  if (head && (!seen.has(head.hash) || entries < head.entries)) return { ok: false, entries, truncated: true };
  return { ok: true, entries, ...(incomplete ? { incomplete } : {}) };
}

module.exports = { add, setStatus, list, verify, SEVERITY, STATUS };
